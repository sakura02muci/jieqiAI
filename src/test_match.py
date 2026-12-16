import json
import unittest
from pathlib import Path

from jieqi_experiment import Trainer, normalize
from jieqi_game import CASES, Game
from match import compare, policies


class MatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.game = Game(CASES["flank"])

    def test_linear_readout_against_direct_weighting(self):
        trainer = Trainer(self.game, "C", 11)
        direct = trainer.zeros()
        for t in range(1, 26):
            reach = []
            for i, info in enumerate(self.game.infos):
                weight = 1.
                if info.parent is not None:
                    j, action = info.parent
                    weight = reach[j] * trainer.learners[j].policy[action]
                reach.append(weight)
                for a, p in enumerate(trainer.learners[i].policy):
                    direct[i][a] += t * weight * p
            trainer.step()
        v0, v1 = policies(self.game, 11, 25)
        self.assertEqual(v0, [normalize(row) for row in trainer.sums])
        for row, expected in zip(v1, direct):
            for x, y in zip(row, normalize(expected)):
                self.assertAlmostEqual(x, y)

    def test_swapping_versions_reverses_advantage(self):
        a, b = policies(self.game, 23, 25)
        self.assertEqual(compare(self.game, a, a)["advantage"], 0.)
        self.assertAlmostEqual(compare(self.game, a, b)["advantage"], -compare(self.game, b, a)["advantage"])
        self.assertEqual(*policies(self.game, 23, 1))

    def test_pilot_replay(self):
        path = Path(__file__).resolve().parents[1] / "output" / "jieqi-pilot" / "records.jsonl"
        games = {k: Game(c) for k, c in CASES.items()}
        checked = 0
        for line in path.read_text(encoding="utf8").splitlines():
            row = json.loads(line)
            if row["method"] == "C" and row["budget"] == "400":
                game = games[row["case"]]
                a, b = policies(game, row["seed"], 400)
                self.assertEqual(a[0], list(row["root"].values()))
                self.assertEqual(compare(game, a, b)["v0_gap"], row["exploitability"])
                checked += 1
        self.assertEqual(checked, 10)
