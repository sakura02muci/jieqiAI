"""Compare E + linear readout with the original v0 on its own game trees."""
import argparse
import json
from pathlib import Path
from statistics import mean

from jieqi_experiment import SEEDS, Trainer, normalize
from jieqi_game import Game
from match import SUITE, policies, compare


def adaptive(game, seed, steps):
    trainer = Trainer(game, "E", seed)
    weighted = trainer.zeros()
    for t in range(1, steps + 1):
        before = [row[:] for row in trainer.sums]
        trainer.step()
        for output, old, new in zip(weighted, before, trainer.sums, strict=True):
            for i in range(len(output)):
                output[i] += t * (new[i] - old[i])
    return [normalize(row) for row in weighted]


def evaluate(path, steps=400):
    rows = []
    for name, case in SUITE.items():
        game = Game(case)
        for seed in SEEDS:
            v0, linear = policies(game, seed, steps)
            e = adaptive(game, seed, steps)
            trial = compare(game, v0, e)
            rows.append(dict(case=name, seed=seed, steps=steps, v0_gap=trial["v0_gap"],
                             e_gap=trial["v1_gap"], e_vs_v0=trial["advantage"],
                             e_vs_linear=compare(game, linear, e)["advantage"],
                             paired_by_deal=[x["paired"] for x in trial["deals"]]))
    averages = {k: mean(row[k] for row in rows) for k in ("v0_gap", "e_gap", "e_vs_v0", "e_vs_linear")}
    print(averages)
    with path.open("x", encoding="utf8") as f:
        json.dump(dict(averages=averages, records=rows), f, indent=2, allow_nan=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    evaluate(parser.parse_args().output)
