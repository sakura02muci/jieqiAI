//! Separate stdin tasks. A prediction sees only the last mover's codes.
//! A review sees only the next mover's codes. Neither accepts layouts or labels.
use crate::belief::{Local, sampled_opponent};
use jieqi_core::{Game, Position, Ruleset, View};
use jieqi_engine_kit::jep::Control;
use jieqi_engine_kit::search::{Limits, Root};
use jieqifish::{
    nnue::{AccumulatorStack, Network},
    pos::Pos,
    score::{INFINITE, ev},
    search::Pool,
};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead},
    sync::Arc,
};

fn projected(line: &str, task: &str) -> Result<Game, String> {
    let codes: Vec<String> = serde_json::from_str(line).map_err(|e| e.to_string())?;
    let mut g = Game::new(Position::start(), Ruleset::JIEQI);
    for s in codes {
        g.play(s.parse().map_err(|_| "bad code")?)
            .map_err(|e| e.to_string())?;
    }
    let holder = if task != "predict" {
        g.turn()
    } else {
        g.turn().opponent()
    };
    if g.moves().is_empty()
        || g.result().is_some()
        || (task != "trajectory" && g.moves().last().is_none_or(|m| m.code.disclosure.is_none()))
        || g.moves()
            .iter()
            .any(|m| m.code.disclosure.is_some() && (m.side == holder) != m.code.told().is_some())
    {
        return Err("need a live, correctly redacted history for this task".into());
    }
    Ok(g)
}

#[derive(Default)]
pub(super) struct Gate {
    previous: Option<jieqi_core::Move>,
    pub(super) decision: Option<bool>,
}

impl Gate {
    pub(super) fn observe(&mut self, count: u64, threshold: u64, mv: jieqi_core::Move) -> bool {
        if self.decision.is_none() && count >= threshold {
            self.decision = Some(self.previous == Some(mv));
        }
        self.previous = Some(mv);
        self.decision == Some(true)
    }
}

fn search(
    pool: &mut Pool,
    p: &Position,
    depth: Option<i32>,
    nodes: Option<u64>,
    history: bool,
) -> Value {
    run(pool, p, depth, nodes, history, None)
}

#[derive(Clone, Copy)]
enum Stop {
    Stable,
    Always,
}

fn run(
    pool: &mut Pool,
    p: &Position,
    depth: Option<i32>,
    nodes: Option<u64>,
    history: bool,
    policy: Option<Stop>,
) -> Value {
    // Capture resets the reversible stretch. All calls use the same cold search.
    assert_eq!(p.limit_count(), 0);
    run_with_history(pool, p, depth, nodes, history, policy, &[])
}

fn run_with_history(
    pool: &mut Pool,
    p: &Position,
    depth: Option<i32>,
    nodes: Option<u64>,
    history: bool,
    policy: Option<Stop>,
    stretch: &[jieqi_core::Undo],
) -> Value {
    let root = Root {
        position: p,
        view: View::of(p.turn()),
        game: None,
        layout: None,
        stretch,
    };
    pool.clear();
    pool.reset_stop();
    let mut steps = vec![];
    let mut gate = Gate::default();
    let control = pool.stop_flag();
    let mut completed = 0;
    let found=pool.search(&root,Limits{depth,nodes,..Limits::default()},&mut |it,count,_|{
        completed=count;
        if let Some(stop) = policy {
            let stable=gate.observe(count,3000,it.moves[0].mv);
            if stable || (matches!(stop,Stop::Always) && count>=3000){
            // Static leaves can skip a stop poll, so charge actual nodes.
                control.stop();
            }
        }
        if history {
            let a=&it.moves[0];
            // Only earlier improvements within the same completed pass retain a
            // score. Never impute a runner-up score to a fail-low move.
            let other=it.moves.get(1).filter(|r|r.score > -INFINITE).map(|r|{
                json!({"mv":r.mv.to_string(),"gap":ev(a.score)-ev(r.score)})
            });
            steps.push(json!({"d":it.depth,"mv":a.mv.to_string(),"ev":ev(a.score),"nodes":count,"other":other}));
        }
    });
    let it = found.iteration.expect("nonterminal");
    let mut value = json!({"mv":it.moves[0].mv.to_string(),"d":it.depth,"nodes":found.nodes});
    value["kill"] = json!(jieqifish::score::kill_moves(it.moves[0].score));
    value["completedNodes"] = json!(completed);
    if matches!(policy, Some(Stop::Stable)) {
        value["stop"] = json!(gate.decision);
    }
    if history {
        value["steps"] = json!(steps);
    }
    value
}

fn predict(pool: &mut Pool, local: &mut Local, g: &Game) -> Value {
    let pos = g.position();
    let p = Pos::new(pos);
    let moves = g.legal_moves();
    let mut trial = |position: &Position, full: bool| {
        let mut row = json!({});
        if full {
            let v = Pos::new(position);
            let mut best = None;
            for &mv in &moves {
                let score = local.score(&v, mv).unwrap();
                if best.is_none_or(|(_, s)| score > s) {
                    best = Some((mv, score));
                }
            }
            row["static"] = json!(best.unwrap().0.to_string());
            for depth in [1, 3] {
                row[format!("d{depth}")] = search(pool, position, Some(depth), None, false);
            }
        }
        row["fixed"] = search(pool, position, None, Some(8000), false);
        row
    };
    let base = trial(pos, true);
    let mut samples = vec![];
    for i in 0..4 {
        let q = sampled_opponent(g, &p, i);
        let projected =
            Position::new(q.board().clone(), q.pools(), q.limit(), pos.round()).unwrap();
        assert_eq!(
            projected.pool(pos.turn().opponent()).size(),
            pos.dark_count(pos.turn().opponent())
        );
        assert_eq!(
            projected.pool(pos.turn()).size(),
            pos.dark_count(pos.turn())
                + g.moves().iter().filter(|m| m.code.told().is_some()).count() as u32
        );
        samples.push(trial(&projected, i == 0));
    }
    json!({"capturer":base,"samples":samples})
}

pub fn batch(command: &str, net: Arc<Network>) -> Result<(), String> {
    let limit = command
        .strip_prefix("uniform-")
        .or_else(|| command.strip_prefix("v15-"))
        .and_then(|n| n.parse::<u64>().ok())
        .filter(|n| (1..=80000).contains(n));
    let task = match command {
        "predict" => "predict",
        "review" | "adaptive" | "controls" => "review",
        "trajectory" => "trajectory",
        _ if limit.is_some() && command.starts_with("v15-") => "trajectory",
        _ if limit.is_some() => "review",
        _ => {
            return Err(
                "expected predict, review, adaptive, controls, trajectory, v15-N or uniform-N"
                    .into(),
            );
        }
    };
    let mut pool = Pool::new(net.clone(), 1, 32);
    let mut stack = AccumulatorStack::new();
    let mut local = Local {
        net: &net,
        stack: &mut stack,
        deadline: None,
        cases: None,
    };
    for line in io::stdin().lock().lines() {
        let g = projected(&line.map_err(|e| e.to_string())?, task)?;
        let mut probe = |n, trace, stop| {
            run_with_history(
                &mut pool,
                g.position(),
                None,
                Some(n),
                trace,
                stop,
                g.stretch(),
            )
        };
        let row = if let Some(n) = limit {
            if task == "trajectory" {
                probe(n, false, None)
            } else {
                search(&mut pool, g.position(), None, Some(n), false)
            }
        } else if command == "trajectory" {
            let p = g.position();
            let pool_counts = [
                p.pool(jieqi_core::Side::Red).size(),
                p.pool(jieqi_core::Side::Black).size(),
            ];
            let dark_counts = [
                p.dark_count(jieqi_core::Side::Red),
                p.dark_count(jieqi_core::Side::Black),
            ];
            let current = p.turn().index();
            let entropy = |side: jieqi_core::Side| {
                let pool = p.pool(side);
                let total = pool.size() as f64;
                if total == 0. {
                    0.
                } else {
                    -pool
                        .iter()
                        .map(|(_, n)| {
                            let q = n as f64 / total;
                            q * q.ln()
                        })
                        .sum::<f64>()
                }
            };
            let own = entropy(p.turn());
            let opp = entropy(p.turn().opponent());
            json!({"darkCapture":g.moves().last().unwrap().code.disclosure.is_some(),
                "capture":g.moves().last().unwrap().captured.is_some(),
                "poolSize":pool_counts[current],"darkCount":dark_counts[current],
                "oppPoolSize":pool_counts[1-current],"oppDarkCount":dark_counts[1-current],
                "ownEntropy":own,"oppEntropy":opp,
                "unknownLosses":pool_counts[current]-dark_counts[current],
                "short":probe(16000,false,Some(Stop::Always)),
                "fixed":probe(8000,false,None),
                "trajectory":probe(16000,true,None),
                "reference":probe(80000,false,None)})
        } else if command == "adaptive" {
            run(
                &mut pool,
                g.position(),
                None,
                Some(16000),
                true,
                Some(Stop::Stable),
            )
        } else if command == "controls" {
            json!({"short":run(&mut pool,g.position(),None,Some(16000),false,Some(Stop::Always)),
                   "long":search(&mut pool,g.position(),None,Some(16000),false)})
        } else if task != "predict" {
            json!({"fixed":search(&mut pool,g.position(),None,Some(8000),true),
                "deep":search(&mut pool,g.position(),None,Some(80000),false)})
        } else {
            predict(&mut pool, &mut local, &g)
        };
        println!("{row}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gate_only_checks_the_first_eligible_iteration() {
        let a = jieqi_core::Move::parse("a3a4").unwrap();
        let b = jieqi_core::Move::parse("c3c4").unwrap();
        let mut g = Gate::default();
        assert!(!g.observe(2999, 3000, a));
        assert!(!g.observe(3000, 3000, b));
        assert!(!g.observe(5000, 3000, b));
        let mut g = Gate::default();
        assert!(!g.observe(2999, 3000, a));
        assert!(g.observe(3000, 3000, a));
        assert!(!Gate::default().observe(3500, 3000, a));
    }
    #[test]
    fn tasks_require_different_histories() {
        let prev = r#"["b2b9=R:?","h7h0=C:S"]"#;
        let next = r#"["b2b9=R:S","h7h0=C:?"]"#;
        assert!(projected(prev, "predict").is_ok() && projected(prev, "review").is_err());
        assert!(projected(next, "review").is_ok() && projected(next, "predict").is_err());
        for invalid in [
            r#"["b2b9=R:S","h7h0=C:S"]"#,
            r#"["a3a4=S"]"#,
            r#"{"layout":"x"}"#,
            "[]",
        ] {
            assert!(
                projected(invalid, "predict").is_err() && projected(invalid, "review").is_err()
            );
        }
    }
    #[test]
    fn trajectory_accepts_quiet_history_but_rejects_leaks() {
        for bad in ["[]", r#"["b2b9=R:H"]"#, r#"{"layout":"x"}"#] {
            assert!(projected(bad, "trajectory").is_err());
        }
        let g = projected(r#"["a3a4=S","a6a5=S","e0e1"]"#, "trajectory").unwrap();
        assert_eq!(g.stretch().len(), 1);
        let g = projected(r#"["b2b9=R:?"]"#, "trajectory").unwrap();
        let p = g.position();
        assert_eq!(p.pool(p.turn()).size() - p.dark_count(p.turn()), 1);
    }
    #[test]
    fn private_capture_cannot_change_opponent_sample() {
        let a = projected(r#"["b2b9=R:?","h7h0=C:S"]"#, "predict").unwrap();
        let b = projected(r#"["b2b9=R:?","h7h0=C:H"]"#, "predict").unwrap();
        for seed in 0..16 {
            let sample = |g: &Game| sampled_opponent(g, &Pos::new(g.position()), seed);
            assert!(sample(&a) == sample(&b));
        }
    }
}
