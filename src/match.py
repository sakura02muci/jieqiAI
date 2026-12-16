"""Evaluate the frozen v0 average against linear averaging on the same CFR path."""
import argparse
import json
from dataclasses import asdict
from pathlib import Path
from statistics import mean

from jieqi_experiment import SEEDS, Trainer, normalize, response
from jieqi_game import BLACK, CASES, RED, Case, Game, Node


NEW = {
    "file": Case("r3k4/9/2c6/2p6/9/4P4/2P6/2C6/9/R3K4 w",
                 ("a0", "c3"), ("a9", "c6"), "NP", "rc"),
    "wing": Case("4k2n1/9/6rc1/9/9/4P4/9/6NC1/9/4K2N1 w",
                 ("h0", "h2"), ("h9", "h7"), "RC", "np"),
}
SUITE = {**CASES, **NEW}


def policies(game, seed, steps):
    """The two algorithms differ only at readout. Use exactly the same sampled updates."""
    if steps < 1:
        raise ValueError("steps must be positive")
    trainer = Trainer(game, "C", seed)
    prefixes = trainer.zeros()
    for _ in range(steps):
        for total, row in zip(prefixes, trainer.sums):
            for a, value in enumerate(row):
                total[a] += value
        trainer.step()
    # If S_t = sum_{j<=t} s_j, then sum t*s_t = T*S_T - sum_{t<T} S_t.
    base = [normalize(row) for row in trainer.sums]
    linear = [normalize([max(0., steps * v - acc) for v, acc in zip(row, total)])
              for row, total in zip(trainer.sums, prefixes)]
    return base, linear


def payoff(game, root, red, black):
    """Exact expectation on one deal. Policy lookup uses only the acting player's info id."""
    def visit(node):
        if not isinstance(node, Node):
            return node
        i = node.info
        policy = red if game.infos[i].side == RED else black
        return sum(p * visit(child) for p, child in zip(policy[i], node.children, strict=True))
    return visit(root)


def compare(game, v0, v1):
    def gap(policy):
        return (response(game, policy, RED) - response(game, policy, BLACK)) / 2

    deals = []
    for i, root in enumerate(game.roots):
        red = payoff(game, root, v1, v0)
        black = -payoff(game, root, v0, v1)
        deals.append(dict(deal=i, v1_red=red, v1_black=black, paired=(red + black) / 2))
    return dict(v0_gap=gap(v0), v1_gap=gap(v1), advantage=mean(d["paired"] for d in deals),
                deals=deals)


def evaluate(path, steps):
    path.mkdir(parents=True, exist_ok=False)
    lines = ["# 揭棋 v1 与初版 v0 交叉对局", "",
             "两版共享经典 MCCFR 的采样和更新。v0 按己方到达概率平均，v1 再乘以迭代序号，让后期策略占更高权重。",
             f"每个局面使用种子 {', '.join(map(str, SEEDS))}，各 {steps} 轮，每轮抽两个布局。"
             "每种子逐一枚举四种等概率布局，双方交换执色，按行动概率精确计算保留树内所有走法的期望收益。", "",
             "换色净收益为（v1 执红收益 + v1 执黑收益）/ 2，正值对 v1 有利。"
             "无合法着判负，其他叶子按剩余子力差除以 3000 计分。可利用度越小越好。"
             "所有指标均按种子取平均，计数列是各个种子的净收益符号，平局容差为 1e-12。", "",
             "|局面|来源|v1 执红|v1 执黑|换色净收益|正/平/负|v0 可利用度|v1 可利用度|",
             "|---|---|---:|---:|---:|---:|---:|---:|"]
    with (path / "records.jsonl").open("x", encoding="utf8") as records:
        for name, case in SUITE.items():
            game = Game(case)
            rows = []
            for seed in SEEDS:
                v0, v1 = policies(game, seed, steps)
                row = dict(case=name, seed=seed, steps=steps, **compare(game, v0, v1))
                rows.append(row)
                print(json.dumps(row, allow_nan=False), file=records)
            pos = sum(r["advantage"] > 1e-12 for r in rows)
            neg = sum(r["advantage"] < -1e-12 for r in rows)
            red = mean(d["v1_red"] for r in rows for d in r["deals"])
            black = mean(d["v1_black"] for r in rows for d in r["deals"])
            origin = "首轮" if name in CASES else "新增"
            lines.append(f"|{name}|{origin}|{red:+.7f}|{black:+.7f}|{(red+black)/2:+.7f}|"
                         f"{pos}/{len(rows)-pos-neg}/{neg}|"
                         f"{mean(r['v0_gap'] for r in rows):.7f}|{mean(r['v1_gap'] for r in rows):.7f}|")
            print(lines[-1], flush=True)
    lines.extend(["", "这是四个半回合、每层最多三着的局部评估。每个种子对应同一局面的重复求解，"
                  "各个布局和执色组合也相互关联。不能据此推算整盘胜率、等级分或在线排名。", "",
                  "[逐布局收益](records.jsonl) · [初始局面与暗子池](cases.json)"])
    (path / "cases.json").write_text(json.dumps({k: asdict(c) for k, c in SUITE.items()}, indent=2), encoding="utf8")
    (path / "报告.md").write_text("\n".join(lines) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=400)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.steps < 1:
        parser.error("--steps must be positive")
    evaluate(args.output, args.steps)
