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

fn projected(line: &str, review: bool) -> Result<Game, String> {
    let codes: Vec<String> = serde_json::from_str(line).map_err(|e| e.to_string())?;
    let mut g = Game::new(Position::start(), Ruleset::JIEQI);
    for s in codes {
        g.play(s.parse().map_err(|_| "bad code")?)
            .map_err(|e| e.to_string())?;
    }
    let holder = if review {
        g.turn()
    } else {
        g.turn().opponent()
    };
    if g.result().is_some()
        || g.moves().last().is_none_or(|m| m.code.disclosure.is_none())
        || g.moves()
            .iter()
            .any(|m| m.code.disclosure.is_some() && (m.side == holder) != m.code.told().is_some())
    {
        return Err("need a live, correctly redacted post-capture history".into());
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
    let root = Root {
        position: p,
        view: View::of(p.turn()),
        game: None,
        layout: None,
        stretch: &[],
    };
    pool.clear();
    pool.reset_stop();
    let mut steps = vec![];
    let mut gate = Gate::default();
    let control = pool.stop_flag();
    let found=pool.search(&root,Limits{depth,nodes,..Limits::default()},&mut |it,count,_|{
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
        .and_then(|n| n.parse::<u64>().ok())
        .filter(|n| (1..=80000).contains(n));
    let review = match command {
        "predict" => false,
        "review" | "adaptive" | "controls" => true,
        _ if limit.is_some() => true,
        _ => return Err("expected predict, review, adaptive, controls or uniform-N".into()),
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
        let g = projected(&line.map_err(|e| e.to_string())?, review)?;
        let row = if let Some(n) = limit {
            search(&mut pool, g.position(), None, Some(n), false)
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
        } else if review {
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
        assert!(projected(prev, false).is_ok() && projected(prev, true).is_err());
        assert!(projected(next, true).is_ok() && projected(next, false).is_err());
        for invalid in [
            r#"["b2b9=R:S","h7h0=C:S"]"#,
            r#"["a3a4=S"]"#,
            r#"{"layout":"x"}"#,
            "[]",
        ] {
            assert!(projected(invalid, false).is_err() && projected(invalid, true).is_err());
        }
    }
    #[test]
    fn private_capture_cannot_change_opponent_sample() {
        let a = projected(r#"["b2b9=R:?","h7h0=C:S"]"#, false).unwrap();
        let b = projected(r#"["b2b9=R:?","h7h0=C:H"]"#, false).unwrap();
        for seed in 0..16 {
            let sample = |g: &Game| sampled_opponent(g, &Pos::new(g.position()), seed);
            assert!(sample(&a) == sample(&b));
        }
    }
}
