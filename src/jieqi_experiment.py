"""Chance-sampled CFR pilot with exact imperfect-information best responses."""
import argparse
import json
import platform
import random
from dataclasses import asdict
from pathlib import Path
from statistics import mean, stdev
from time import perf_counter

from jieqi_game import BLACK, CASES, RED, Game, Node

SEEDS = (11, 23, 37, 53, 71)
STEPS = (0, 25, 100, 400)
SECONDS = 0.5


def normalize(v):
    total = sum(v)
    return [x / total for x in v] if total else [1 / len(v)] * len(v)


def project(v, floor):
    """Euclidean projection onto the nonnegative orthant with sum >= floor."""
    pos = [max(0., x) for x in v]
    if sum(pos) >= floor:
        return pos
    total = 0.
    for k, x in enumerate(sorted(v, reverse=True), 1):
        total += x
        shift = (floor - total) / k
        if x + shift <= 0:
            break
        offset = shift
    return [max(0., x + offset) for x in v]


def distance2(x, y):
    return sum((a - b) ** 2 for a, b in zip(x, y))


def noise(x, y):
    return distance2(x, y) / 4


class Learner:
    def __init__(self, n, method):
        self.method = method
        self.floor = 1
        self.total = [0.] * n
        self.prev = [0.] * n
        self.variance = 0.
        self.hat = [1 / n] * n
        self.previous_theta = self.theta = self.hat
        self.policy = self.hat

    def update(self, first, second):
        f = [(a + b) / 2 for a, b in zip(first, second)]
        if self.method == "C":
            self.total = [a + b for a, b in zip(self.total, f)]
            self.policy = normalize([max(0., v) for v in self.total])
            return
        # theta is the prediction used in the just-completed traversal.
        corrected = project([a + b for a, b in zip(self.hat, f)], self.floor)
        threshold = (distance2(self.hat, self.previous_theta) + distance2(self.hat, self.theta)) / 4
        if self.method == "E":
            variance = noise(first, second)
            threshold += variance + self.variance
            self.variance = variance
        if self.method != "F" and distance2(f, self.prev) > threshold + 1e-14:
            self.floor += 1
        self.prev = f
        self.hat = corrected
        self.previous_theta = self.theta
        self.theta = project([a + b for a, b in zip(corrected, f)], self.floor)
        self.policy = normalize(self.theta)


class Trainer:
    def __init__(self, game, method, seed):
        if method not in ("C", "D", "E", "F"):
            raise ValueError(method)
        self.game, self.method = game, method
        self.rng = random.Random(seed)
        self.learners = [Learner(len(i.actions), method) for i in game.infos]
        self.sums = self.zeros()
        self.steps = 0

    def zeros(self):
        return [[0.] * len(i.actions) for i in self.game.infos]

    def sample(self, root):
        out = self.zeros()

        def visit(node, red, black):
            if not isinstance(node, Node):
                return node
            i = node.info
            p = self.learners[i].policy
            if self.game.infos[i].side == RED:
                values = [visit(c, red * q, black) for c, q in zip(node.children, p)]
                weight = black
            else:
                values = [visit(c, red, black * q) for c, q in zip(node.children, p)]
                weight = -red
            v = sum(q * u for q, u in zip(p, values))
            for a, u in enumerate(values):
                out[i][a] += weight * (u - v)
            return v

        visit(root, 1., 1.)
        return out

    def step(self, *, exact=False):
        # Exact own reach for the averaging pass, including unsampled information sets.
        reach = []
        for i, info in enumerate(self.game.infos):
            weight = 1.
            if info.parent is not None:
                j, action = info.parent
                weight = reach[j] * self.learners[j].policy[action]
            reach.append(weight)
            for a, q in enumerate(self.learners[i].policy):
                self.sums[i][a] += weight * q
        if exact:
            samples = [self.sample(root) for root in self.game.roots]
            first = second = [[sum(col) / len(samples) for col in zip(*rows)] for rows in zip(*samples)]
        else:
            first = self.sample(self.rng.choice(self.game.roots))
            second = self.sample(self.rng.choice(self.game.roots))
        for learner, g1, g2 in zip(self.learners, first, second):
            learner.update(g1, g2)
        self.steps += 1

    def metrics(self):
        policy = [normalize(v) for v in self.sums]
        high = response(self.game, policy, RED)
        low = response(self.game, policy, BLACK)
        if low > high + 1e-12:
            raise ArithmeticError("Inconsistent best responses")
        return dict(steps=self.steps, upper=high, lower=low, exploitability=max(0., high - low) / 2,
                    floor=None if self.method == "C" else mean(l.floor for l in self.learners),
                    root=dict(zip(self.game.infos[0].actions, policy[0])))


def response(game, policy, side):
    """Red payoff when 'side' best responds. Share one action across each information set."""
    weights, levels, values = {}, {}, {}

    def walk(node, weight, depth):
        if not isinstance(node, Node):
            return
        i = node.info
        weights[node] = weight
        levels.setdefault(depth, set()).add(i)
        for c, q in zip(node.children, policy[i]):
            walk(c, weight if game.infos[i].side == side else weight * q, depth + 1)

    for root in game.roots:
        walk(root, 1 / len(game.roots), 0)
    for depth in sorted(levels, reverse=True):
        for i in levels[depth]:
            info = game.infos[i]
            rows = [[values.get(c, c) for c in n.children] for n in info.nodes]
            if info.side == side:
                scores = [sum(weights[n] * u for n, u in zip(info.nodes, column)) for column in zip(*rows)]
                best = (max if side == RED else min)(range(len(scores)), key=scores.__getitem__)
                for n, row in zip(info.nodes, rows):
                    values[n] = row[best]
            else:
                for n, row in zip(info.nodes, rows):
                    values[n] = sum(q * u for q, u in zip(policy[i], row))
    return mean(values.get(root, root) for root in game.roots)


def trial(game, name, method, seed):
    base = dict(case=name, method=method, seed=seed)
    trainer = Trainer(game, method, seed)
    elapsed = 0.
    for target in STEPS:
        start = perf_counter()
        while trainer.steps < target:
            trainer.step()
        elapsed += perf_counter() - start
        yield dict(**base, budget=str(target), seconds=elapsed, **trainer.metrics())
    trainer = Trainer(game, method, seed)
    start = perf_counter()
    while perf_counter() - start < SECONDS:
        trainer.step()
    elapsed = perf_counter() - start
    yield dict(**base, budget="time", seconds=elapsed, **trainer.metrics())


def summary(records):
    lines = ["# 揭棋短残局实验数据", "",
             "可利用度越低越好，± 后为五个种子间的样本标准差。R 是各信息集的下限均值。"
             "计时包括采样、遗憾更新和平均策略累积，排除建树和评估。", "",
             "C 为经典累计遗憾，D 为自适应预测投影，E 在 D 上加入噪声修正。"
             "配对列按可利用度更低、相同、更高的次数排列，平局容差为 1e-12。", ""]
    for name in CASES:
        lines += [f"## {name}", "", "|预算|组别|可利用度|平均轮数|平均秒数|平均 R|对 C 优/平/劣|对 D 优/平/劣|",
                  "|---|---|---:|---:|---:|---:|---:|---:|"]
        for budget in [*map(str, STEPS), "time"]:
            pairs = {}
            for m in "CDE":
                rows = sorted((r for r in records if (r["case"], r["budget"], r["method"]) == (name, budget, m)),
                              key=lambda r: r["seed"])
                assert [r["seed"] for r in rows] == list(SEEDS)
                errors = [r["exploitability"] for r in rows]
                pairs[m] = errors

                def compare(other):
                    if other == m or other not in pairs:
                        return "—"
                    diff = [a - b for a, b in zip(errors, pairs[other])]
                    w = sum(d < -1e-12 for d in diff)
                    l = sum(d > 1e-12 for d in diff)
                    return f"{w}/{len(diff)-w-l}/{l}"

                floor = "—" if m == "C" else f'{mean(r["floor"] for r in rows):.2f}'
                label = f"{SECONDS} 秒" if budget == "time" else f"{budget} 轮"
                lines.append(f"|{label}|{m}|{mean(errors):.6f} ± {stdev(errors):.6f}|"
                             f'{mean(r["steps"] for r in rows):.1f}|{mean(r["seconds"] for r in rows):.4f}|'
                             f' {floor} |{compare("C")}|{compare("D")}|')
        lines.append("")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    path = parser.parse_args().output
    path.mkdir(exist_ok=False, parents=True)
    records, cases = [], {}
    with (path / "records.jsonl").open("w", encoding="utf8") as out:
        for name, case in CASES.items():
            game = Game(case)
            cases[name] = dict(**asdict(case), depth=game.depth, width=game.width, layouts=len(game.roots),
                               infos=len(game.infos), leaves=game.leaves, nodes=sum(len(i.nodes) for i in game.infos))
            for k, seed in enumerate(SEEDS):
                for method in ("CDE", "DEC", "ECD")[k % 3]:
                    for record in trial(game, name, method, seed):
                        records.append(record)
                        print(json.dumps(record, allow_nan=False), file=out, flush=True)
                print(name, seed, "done", flush=True)
    config = dict(cases=cases, seeds=SEEDS, steps=STEPS, seconds=SECONDS,
                  python=platform.python_version(), os=platform.platform(), cpu=platform.processor())
    (path / "config.json").write_text(json.dumps(config, indent=2), encoding="utf8")
    (path / "summary.md").write_text(summary(records), encoding="utf8")


if __name__ == "__main__":
    main()
