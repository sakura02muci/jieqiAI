//! A three-ply, player-view experiment. No layout or arbiter is needed.
use jieqi_core::{Game, Move, PieceType, Pool, Position, Ruleset, View};
use jieqi_engine_kit::{rng::Rng, search::Root};
use jieqifish::{
    nnue::{AccumulatorStack, Network, output_to_score},
    pos::Pos,
    score::ev,
};
use serde_json::{Value, json};
use std::time::Instant;

pub fn valid(root: &Root) -> bool {
    root.layout.is_none()
        && root.view == View::of(root.position.turn())
        && root.game.is_some_and(|g| {
            g.layout().is_none()
                && g.rules() == Ruleset::JIEQI
                && g.start() == &Position::start()
                && g.moves().iter().all(|m| {
                    m.code.disclosure.is_none() || (m.side == g.turn()) == m.code.told().is_some()
                })
        })
}

fn draw(pool: &mut Pool, rng: &mut Rng) -> PieceType {
    let mut k = rng.below(pool.size() as usize);
    let copy = *pool;
    for (id, count) in copy.iter() {
        if k < count as usize {
            pool.remove(id);
            return id;
        }
        k -= count as usize;
    }
    unreachable!("empty pool")
}

// The mover just took a dark piece, and its identity is not public.
// Undo ALL earlier private disclosures to the mover when modelling the opponent.
// Their knowledge of our past losses is latent. Sample once after public reveals.
fn opponent(g: &Game, after: &Pos) -> Pos {
    sampled_opponent(g, after, 0)
}

pub(super) fn sampled_opponent(g: &Game, after: &Pos, sample: u64) -> Pos {
    let them = after.turn();
    let us = them.opponent();
    let mut pools = after.pools();
    for m in g.moves() {
        if m.side == us
            && let Some(id) = m.code.told()
        {
            pools[them.index()].add(id);
        }
    }
    let mut rng = Rng::new(after.board().key() ^ jieqi_engine_kit::rng::mix64(sample));
    while pools[us.index()].size() > after.dark_count(us) {
        draw(&mut pools[us.index()], &mut rng);
    }
    Pos::from_parts(after.board().clone(), pools, after.limit())
}

fn outcomes(p: &Pos, mv: Move) -> Vec<(Option<PieceType>, f64)> {
    if p.board().is_dark(mv.from()) {
        p.pool(p.turn())
            .odds()
            .map(|o| (Some(o.identity), o.probability()))
            .collect()
    } else {
        vec![(None, 1.)]
    }
}

fn gain(rows: &[(f64, Vec<f64>)]) -> f64 {
    let mut means = vec![0.; rows[0].1.len()];
    let mut informed = 0.;
    for (prob, scores) in rows {
        informed += prob * scores.iter().copied().fold(0., f64::max);
        for (total, v) in means.iter_mut().zip(scores) {
            *total += prob * v;
        }
    }
    (informed - means.into_iter().fold(0., f64::max)).max(0.)
}

pub struct Local<'a> {
    pub net: &'a Network,
    pub stack: &'a mut AccumulatorStack,
    pub deadline: Option<Instant>,
    pub cases: Option<Vec<Value>>,
}

impl Local<'_> {
    // EV for the mover. Average the moving piece's public reveal. Stop at
    // the horizon without any further private disclosure, identical in both arms.
    pub(super) fn score(&mut self, p: &Pos, mv: Move) -> Option<f64> {
        if self.deadline.is_some_and(|d| Instant::now() >= d) {
            return None;
        }
        let mut value = 0.;
        for (id, prob) in outcomes(p, mv) {
            let mut child = p.clone();
            child.make(mv, id, None);
            let v = if !child.board().has_legal_move() {
                1.
            } else if child.piece_count() == 2 {
                0.5
            } else {
                self.stack.reset();
                1. - ev(output_to_score(self.stack.evaluate(self.net, &child)))
            };
            value += prob * v;
        }
        Some(value)
    }

    // after still includes the captured identity. Public reply reveal and
    // private capture are exchangeable draws without replacement: condition
    // on the public reveal first, then enumerate the remaining identities.
    fn conditional(&mut self, after: &Pos, reply: Move) -> Option<(f64, Vec<Value>)> {
        let mut total = 0.;
        let mut branches = vec![];
        for (reveal, p) in outcomes(after, reply) {
            let mut public = after.clone();
            public.make(reply, reveal, None);
            let moves = public.board().legal_moves();
            let them = after.turn();
            let mut rows = vec![];
            let mut ids = vec![];
            for o in public.pool(them).odds() {
                let mut informed = after.clone();
                // Remove the disclosure from the opponent's pool only in our view.
                let mut pools = informed.pools();
                pools[them.index()].remove(o.identity);
                informed = Pos::from_parts(informed.board().clone(), pools, informed.limit());
                informed.make(reply, reveal, None);
                let mut values = Vec::with_capacity(moves.len());
                for &mv in &moves {
                    values.push(self.score(&informed, mv)?);
                }
                if moves.is_empty() {
                    values.push(0.);
                }
                ids.push(o.identity.letter().to_string());
                rows.push((o.probability(), values));
            }
            let delta = gain(&rows);
            total += p * delta;
            if self.cases.is_some() {
                branches.push(json!({"p":p,"reveal":reveal.map(|t|t.letter()),"ids":ids,"rows":rows,
                    "actions":moves.iter().map(ToString::to_string).collect::<Vec<_>>(),"gain":delta}));
            }
        }
        Some((total, branches))
    }

    pub fn estimate(&mut self, g: &Game, mv: Move) -> Option<f64> {
        let mut after = Pos::new(g.position());
        if !after.board().is_dark(mv.to()) {
            return Some(0.);
        }
        // One deterministic sample of the mover's public reveal.
        let reveal = after.board().is_dark(mv.from()).then(|| {
            let mut pool = after.pool(after.turn());
            draw(
                &mut pool,
                &mut Rng::new(after.board().key() ^ u64::from(mv.bits() & 127)),
            )
        });
        after.make(mv, reveal, None);
        let opp = opponent(g, &after);
        let mut replies = vec![];
        for &r in &opp.board().legal_moves() {
            replies.push((r, self.score(&opp, r)?));
        }
        replies.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut result = 0.;
        let mut data = vec![];
        for (i, &(r, _)) in replies
            .iter()
            .take(if self.cases.is_some() { 2 } else { 1 })
            .enumerate()
        {
            let (v, branches) = self.conditional(&after, r)?;
            if i == 0 {
                result = v;
            }
            if self.cases.is_some() {
                data.push(json!({"move":r.to_string(),"branches":branches}));
            }
        }
        if let Some(cases) = &mut self.cases {
            cases.push(json!({"capture":mv.to_string(),"reveal":reveal.map(|t|t.letter()),"replies":data,"gain":result}));
        }
        Some(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jieqi_core::{MoveCode, Side};

    #[test]
    fn identities_must_change_the_decision() {
        assert_eq!(gain(&[(0.5, vec![1., 0.]), (0.5, vec![0., 1.])]), 0.5);
        assert_eq!(gain(&[(0.5, vec![1., 0.]), (0.5, vec![0.5, 0.])]), 0.);
        assert_eq!(gain(&[(1., vec![0.2, 0.3])]), 0.);
        assert_eq!(gain(&[(0.75, vec![1., 0.]), (0.25, vec![0., 1.])]), 0.25);
    }
    #[test]
    fn without_replacement() {
        let mut pool = Pool::FULL;
        let mut rng = Rng::new(42);
        let draws: Pool = (0..15).map(|_| draw(&mut pool, &mut rng)).collect();
        assert!(pool.is_empty());
        assert_eq!(draws, Pool::FULL);
    }
    fn sample(id: &str) -> Game {
        let mut g = Game::new(Position::start(), Ruleset::JIEQI);
        for code in [format!("b2b9=R:{id}"), "h7h0=C:?".into()] {
            g.play(code.parse::<MoveCode>().unwrap()).unwrap();
        }
        g
    }
    #[test]
    fn same_opponent_observation_same_pools() {
        let project = |g: &Game| {
            let mut p = Pos::new(g.position());
            let mv = Move::parse("b9a9").unwrap();
            assert!(p.board().is_legal(mv));
            p.make(mv, None, None);
            opponent(g, &p)
        };
        let a = sample("R");
        let b = sample("S");
        assert_ne!(a.position().pools(), b.position().pools());
        let opp = project(&a);
        assert!(opp == project(&b));
        assert_eq!(opp.pool(Side::Red).size(), opp.dark_count(Side::Red));
        assert_eq!(
            opp.pool(Side::Black).size(),
            opp.dark_count(Side::Black) + 2
        );
    }
    #[test]
    fn reject_wrong_view() {
        let g = sample("R");
        for view in View::ALL {
            let r = Root {
                view,
                position: g.position(),
                game: Some(&g),
                stretch: g.stretch(),
                layout: None,
            };
            assert_eq!(valid(&r), view == View::Red);
        }
    }
}
