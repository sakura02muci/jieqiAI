"""Rule, information-isolation, solver and best-response regression checks."""
import itertools
import unittest
from types import SimpleNamespace

from jieqi_game import BLACK, CASES, RED, Game, Info, Node, Referee, parse_move
from jieqi_experiment import Learner, Trainer, noise, project, response


def pennies():
    # Black's two nodes are one information set: it cannot see Red's choice.
    left, right = Node(1, [1., -1.]), Node(1, [-1., 1.])
    root = Node(0, [left, right])
    return SimpleNamespace(roots=[root], infos=[
        Info(RED, ("H", "T"), None, [root]),
        Info(BLACK, ("H", "T"), None, [left, right])])


class JieqiTests(unittest.TestCase):
    def test_cover_role_and_reveal(self):
        case = CASES["cannon"]
        board = Referee(case.fen, next(case.deals()))
        move = parse_move("b2b9")
        self.assertIn(move, list(board.legal_moves()))
        self.assertEqual(board.dark[move[0]], "P")
        child, observation, taken = board.advance(move)
        self.assertEqual(observation, ("b2b9", "P"))
        self.assertEqual(taken, "r")
        self.assertEqual(child.board[move[1]], "P")
        self.assertNotIn(move[1], child.dark)
        self.assertIn(move[0], board.dark)  # Parent is unchanged.

    def test_unseen_identity_does_not_change_initial_actions(self):
        for case in CASES.values():
            actions = [Referee(case.fen, deal).choices(1000) for deal in case.deals()]
            self.assertTrue(all(a == actions[0] for a in actions))
            game = Game(case)
            self.assertEqual(len(game.infos[0].nodes), 4)
            # Captured covered identities separate the capturer's observations.
            public = {}
            for side, history, private in game.ids:
                public.setdefault((side, history), set()).add(private)
            self.assertTrue(any(len(v) > 1 for v in public.values()))

    def test_open_advisor_and_elephant(self):
        board = Referee("4k4/9/9/9/9/4P4/9/3B5/9/4KA3 w", {})
        self.assertIn(parse_move("f0g1"), list(board.legal_moves()))
        self.assertIn(parse_move("d2f4"), list(board.legal_moves()))
        board = Referee("4k4/9/9/9/9/4P4/9/9/3a5/4K4 w", {})
        self.assertTrue(board.in_check(RED))
        board = Referee("4k4/9/9/9/9/4P4/9/2b6/9/4K4 w", {})
        self.assertTrue(board.in_check(RED))
        covered = {parse_move("c2c2")[0]: "p"}
        board = Referee(board.fen(), covered)
        self.assertFalse(board.in_check(RED))
        cross = Referee("4k4/9/9/9/9/2B1P4/9/9/9/4K4 w", {})
        self.assertIn(parse_move("c4a6"), list(cross.legal_moves()))

    def test_two_private_captures(self):
        game = Game(CASES["flank"])
        h = (("c5a6", None), ("a4c3", None))
        after_red = game.ids[BLACK, h[:1], ()]
        self.assertEqual(len(game.infos[after_red].nodes), 4)
        red_infos = [game.ids[RED, h, ((0, p),)] for p in ("r", "n")]
        self.assertNotEqual(*red_infos)
        for i in red_infos:
            self.assertEqual(len(game.infos[i].nodes), 2)

    def test_exact_zero_noise_and_fixed_floor(self):
        game = Game(CASES["flank"])
        d, e, f = (Trainer(game, m, 23) for m in "DEF")
        for _ in range(25):
            d.step(exact=True)
            e.step(exact=True)
            f.step()
        self.assertEqual(d.metrics(), e.metrics())
        self.assertTrue(all(l.floor == 1 for l in f.learners))

    def test_projection(self):
        for v in ([0., 0.], [-5., 2., -1.], [-5., -7.], [3., 4.], [-1., .2, .5]):
            for floor in (1., 3., 10.):
                p = project(v, floor)
                self.assertTrue(all(x >= 0 for x in p))
                self.assertGreaterEqual(sum(p) + 1e-12, floor)
                if sum(max(0., x) for x in v) >= floor:
                    self.assertEqual(p, [max(0., x) for x in v])
                else:
                    self.assertAlmostEqual(sum(p), floor)
                    shifts = [a - b for a, b in zip(p, v) if a > 0]
                    self.assertLess(max(shifts) - min(shifts), 1e-12)
                    self.assertTrue(all(b + shifts[0] <= 1e-12 for a, b in zip(p, v) if a == 0))

    def test_noise_unbiased_for_two_sample_mean(self):
        samples = ([1., 2.], [-1., 0.], [3., -2.])
        center = [sum(x[j] for x in samples) / 3 for j in range(2)]
        expected = sum(sum((x[j] - center[j]) ** 2 for j in range(2)) for x in samples) / 3 / 2
        measured = sum(noise(x, y) for x, y in itertools.product(samples, repeat=2)) / 9
        self.assertAlmostEqual(expected, measured)

    def test_shared_information_best_response(self):
        game = pennies()
        self.assertAlmostEqual(response(game, [[.5, .5], [.5, .5]], RED), 0.)
        self.assertAlmostEqual(response(game, [[.5, .5], [.5, .5]], BLACK), 0.)
        self.assertEqual(response(game, [[1., 0.], [1., 0.]], RED), 1.)
        self.assertEqual(response(game, [[1., 0.], [1., 0.]], BLACK), -1.)
        # A clairvoyant responder could get 1, but a legal responder gets 0.
        a, b = Node(0, [1., -1.]), Node(0, [-1., 1.])
        hidden = SimpleNamespace(roots=[a, b], infos=[Info(RED, ("a", "b"), None, [a, b])])
        self.assertEqual(response(hidden, [[1., 0.]], RED), 0.)

    def test_exact_response_matches_exhaustive_policies(self):
        game = pennies()
        policy = [[.2, .8], [.7, .3]]
        def value(node, response_side, choices):
            if not isinstance(node, Node):
                return node
            p = ([float(a == choices[node.info]) for a in range(2)]
                 if game.infos[node.info].side == response_side else policy[node.info])
            return sum(q * value(c, response_side, choices) for q, c in zip(p, node.children))
        for side, fn in ((RED, max), (BLACK, min)):
            brute = fn(value(game.roots[0], side, c) for c in itertools.product(range(2), repeat=2))
            self.assertAlmostEqual(response(game, policy, side), brute)

    def test_regret_update_and_noise_threshold(self):
        c = Learner(2, "C")
        c.update([1., -1.], [1., -1.])
        self.assertEqual(c.policy, [1., 0.])
        c.update([-2., 2.], [-2., 2.])
        self.assertEqual(c.total, [-1., 1.])
        self.assertEqual(c.policy, [0., 1.])
        d, e = Learner(2, "D"), Learner(2, "E")
        d.update([2., -2.], [0., 0.])
        e.update([2., -2.], [0., 0.])
        self.assertEqual(d.floor, 2)
        self.assertEqual(e.floor, 1)

    def test_reproducible_and_finite(self):
        game = Game(CASES["cannon"])
        for method in "CDE":
            a, b = Trainer(game, method, 11), Trainer(game, method, 11)
            for _ in range(25):
                a.step()
                b.step()
            self.assertEqual(a.metrics(), b.metrics())
            self.assertGreaterEqual(a.metrics()["exploitability"], 0.)
            for learner in a.learners:
                self.assertAlmostEqual(sum(learner.policy), 1.)
                self.assertTrue(all(q >= 0 for q in learner.policy))


if __name__ == "__main__":
    unittest.main()
