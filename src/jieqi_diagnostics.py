"""Post-pilot diagnostic controls. Fixed iterations only, no timing comparison."""
import argparse
import json
from pathlib import Path
from statistics import mean

from jieqi_experiment import SEEDS, STEPS, Trainer
from jieqi_game import CASES, Game


def controls():
    for name, case in CASES.items():
        game = Game(case)
        for exact in (False, True):
            for method in ("CDF" if exact else "F"):
                for seed in ([None] if exact else SEEDS):
                    trainer = Trainer(game, method, seed if seed is not None else 0)
                    for target in STEPS[1:]:
                        while trainer.steps < target:
                            trainer.step(exact=exact)
                        yield dict(case=name, method=method, exact=exact, seed=seed, **trainer.metrics())


def check(pilot):
    rows = [json.loads(line) for line in (pilot / "records.jsonl").read_text(encoding="utf8").splitlines()]
    expected = {(c, m, s, b) for c in CASES for m in "CDE" for s in SEEDS for b in [*map(str, STEPS), "time"]}
    assert len(rows) == len(expected)
    assert {(r["case"], r["method"], r["seed"], r["budget"]) for r in rows} == expected
    for r in rows:
        assert -1 <= r["lower"] <= r["upper"] + 1e-12 <= 1 + 1e-12
        assert abs(sum(r["root"].values()) - 1) < 1e-10
        assert abs((r["upper"] - r["lower"]) / 2 - r["exploitability"]) < 1e-12
    # Re-run the fixed-budget experiments after introducing the new controls.
    for name, case in CASES.items():
        game = Game(case)
        for m in "CDE":
            for seed in SEEDS:
                trainer = Trainer(game, m, seed)
                for r in rows:
                    if (r["case"], r["method"], r["seed"]) != (name, m, seed) or r["budget"] == "time":
                        continue
                    while trainer.steps < int(r["budget"]):
                        trainer.step()
                    assert all(r[k] == v for k, v in trainer.metrics().items())
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pilot", type=Path, required=True)
    path = parser.parse_args().pilot
    base = check(path)
    print("All 150 pilot records checked. Fixed-step replay matched.", flush=True)
    extra = list(controls())
    with (path / "controls.jsonl").open("x", encoding="utf8") as out:
        for record in extra:
            print(json.dumps(record, allow_nan=False), file=out)
    for name in CASES:
        for exact in (False, True):
            for method in ("CDF" if exact else "CDEF"):
                rows = [r for r in base + extra if r.get("exact", False) == exact
                        and r["case"] == name and r["method"] == method
                        and r["steps"] == STEPS[-1] and r.get("budget") != "time"]
                print(name, "exact" if exact else "sample", method, len(rows),
                      mean(r["exploitability"] for r in rows), mean(r["floor"] or 0 for r in rows),
                      {a: round(mean(r["root"][a] for r in rows), 5) for a in rows[0]["root"]})
