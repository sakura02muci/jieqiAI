mod belief;
mod response;

use belief::Local;
use jieqi_core::Move;
use jieqi_engine_kit::{
    jep::{self, About, Control, Engine},
    search::{Eval, Limits, Report, Root},
};
use jieqifish::{
    nnue::{AccumulatorStack, Network},
    protocol::Jieqifish,
};
use serde_json::{Value, json};
use std::{
    env,
    fs::OpenOptions,
    io::Write,
    sync::Arc,
    time::{Duration, Instant},
};

struct Experiment {
    base: Jieqifish,
    net: Arc<Network>,
    stack: AccumulatorStack,
    mode: String,
    trace: Option<std::fs::File>,
}

impl Engine for Experiment {
    fn about(&self) -> About {
        let mut a = self.base.about();
        a.name = format!("Jieqifish + belief ({})", self.mode);
        a.views = vec!["red".into(), "black".into()];
        a.rules = vec!["jieqi".into()];
        a
    }
    fn options(&self) -> Vec<Value> {
        self.base
            .options()
            .into_iter()
            .filter(|o| o["name"] != "net")
            .collect()
    }
    fn set_option(&mut self, name: &str, v: &Value) -> Result<(), String> {
        if name == "net" {
            return Err("network locked for experiment".into());
        }
        self.base.set_option(name, v)
    }
    fn new_game(&mut self) {
        self.base.new_game();
    }
    fn control(&self) -> Arc<dyn Control> {
        self.base.control()
    }
    fn search(
        &mut self,
        root: &Root,
        mut limits: Limits,
        report: &mut dyn FnMut(Report),
    ) -> Option<(Move, Eval)> {
        if !belief::valid(root) {
            return None;
        }
        if self.mode == "off" {
            return self.base.search(root, limits, report);
        }
        let start = Instant::now();
        if self.mode == "v14" {
            // Only bank time where it carries over. Fixed-time and fixed-node
            // requests keep the unmodified upstream policy.
            let soft = limits.soft_ms.unwrap_or(0);
            let eligible = !limits.fixed_time
                && soft >= 6
                && !limits.infinite
                && limits.candidates == 0
                && root
                    .game
                    .unwrap()
                    .moves()
                    .last()
                    .is_some_and(|m| m.code.disclosure.is_some());
            if eligible {
                limits.soft_ms = Some((soft * 17 / 10).min(limits.hard_ms.unwrap_or(soft)));
            }
            let mut gate = response::Gate::default();
            let control = self.base.control();
            let mut depth = 0;
            let best = self.base.search(root, limits, &mut |r| {
                depth = r.depth;
                if eligible
                    && let Some(&mv) = r.line.first()
                    && gate.observe(r.time_ms, soft / 3, mv)
                {
                    control.stop();
                }
                report(r)
            })?;
            if let Some(f) = &mut self.trace {
                let row = json!({"eligible":eligible,"stop":gate.decision,"depth":depth,"us":start.elapsed().as_micros()});
                f.write_all(format!("{row}\n").as_bytes())
                    .expect("write v14 trace");
            }
            return Some(best);
        }
        let probe = self.mode == "probe";
        let p = root.position;
        let hard = limits.hard_ms.unwrap_or_default();
        let eligible = (probe || (limits.fixed_time && hard >= 18 && !limits.infinite))
            && p.pool(p.turn().opponent()).distinct() > 1
            && p.board()
                .legal_moves()
                .iter()
                .any(|m| p.board().is_dark(m.to()));
        if eligible {
            limits.candidates = limits.candidates.max(2);
            if !probe {
                let reserve = (hard / 10).clamp(2, 5);
                limits.hard_ms = Some(hard - reserve);
                limits.soft_ms = Some((hard - reserve) * 55 / 100);
            }
        }
        let mut top = vec![];
        let mut depth = 0;
        let best = self.base.search(root, limits, &mut |r| {
            depth = r.depth;
            top = r
                .candidates
                .iter()
                .take(2)
                .map(|c| (c.mv, c.eval))
                .collect();
            report(r)
        })?;
        let mut pick = best;
        let mut local = Local {
            net: &self.net,
            stack: &mut self.stack,
            deadline: (!probe).then(|| start + Duration::from_millis(hard.min(60000))),
            cases: probe.then(Vec::new),
        };
        let mut bonuses = [0.; 2];
        let mut attempted = false;
        let mut complete = false;
        let gap = if top.len() == 2 {
            top[0].1.ev - top[1].1.ev
        } else {
            1.
        };
        let close = top.len() == 2
            && best.0 == top[0].0
            && best.1.kill.is_none()
            && top.iter().all(|(_, e)| e.kill.is_none())
            && gap.abs() <= 0.02;
        if eligible && (probe || close) && top.iter().any(|(m, _)| p.board().is_dark(m.to())) {
            attempted = true;
            complete = true;
            for (i, (m, _)) in top.iter().enumerate() {
                if let Some(v) = local.estimate(root.game.unwrap(), *m) {
                    bonuses[i] = v;
                } else {
                    complete = false;
                    break;
                }
            }
            // Preserve the base search when observations are incomplete or tied.
            if complete
                && close
                && self.mode != "sham"
                && bonuses[1] - bonuses[0] > gap.max(0.) + 1e-9
            {
                pick = top[1];
            }
        }
        if let Some(f) = &mut self.trace {
            let row = json!({"eligible":eligible,"attempted":attempted,"complete":complete,"close":close,
                "gain":bonuses,"gap":gap,"depth":depth,"base":best.0.to_string(),
                "pick":pick.0.to_string(),"us":start.elapsed().as_micros(),"cases":local.cases});
            f.write_all(format!("{row}\n").as_bytes())
                .expect("write research trace");
        }
        Some(pick)
    }
}

fn main() -> Result<(), String> {
    let mode = env::var("BELIEF_MODE").unwrap_or("off".into());
    if !matches!(mode.as_str(), "off" | "sham" | "v11" | "probe" | "v14") {
        return Err("bad mode".into());
    }
    let net = Arc::new(
        Network::load(env::var("JIEQI_NET").map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?,
    );
    if net.id() != "91958c17" {
        return Err("expected gen 172".into());
    }
    if let Some(command) = env::args().nth(1) {
        return response::batch(&command, net);
    }
    let trace = env::var_os("BELIEF_TRACE").map(|path| {
        OpenOptions::new()
            .append(true)
            .create(true)
            .open(path)
            .unwrap()
    });
    jep::run(Experiment {
        base: Jieqifish::new(net.clone()),
        net,
        mode,
        trace,
        stack: AccumulatorStack::new(),
    })
}
