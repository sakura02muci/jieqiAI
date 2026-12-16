# 揭棋 AI

独立的揭棋实验工作区。用 Python 3.10 或更新版本在根目录运行，只依赖标准库。首轮实验使用 Python 3.13.5。

## v1 与 v0 对局

[评测报告](output/v1-v0/报告.md) · [逐布局数据](output/v1-v0/records.jsonl) · [对局代码](src/match.py)

v1 只改变最终策略的平均权重。同一轮的两版共用采样、遗憾和行动概率，v1 让越靠后的轮次占越高的权重。代码读取每轮历史累计值，无需重新搜索一遍。两版各执红和黑，按四种布局的真实先验计算期望收益。

```powershell
python -B -X utf8 src/match.py --output output/match-replay
```

首轮四个局面中，20 组局面与种子组合的换色净收益均为正，平均 +0.001020。v0 与 v1 的平均可利用度分别为 0.001132 和 0.000022。结合两项结果，线性平均在这些小树上减轻了早期探索对最终策略的影响，实际对局收益差距很小。只在同轮数下比较，尚未验证等耗时表现、全盘胜率和外部对手。

## v0 基线

Git 标签 `v0` 保存首版揭棋短残局求解器、规则、测试、首轮数据与文档。默认对手选首轮表现最好的 C 组，经典机会采样 MCCFR。按局面、种子训练 400 轮，每轮有放回抽两份布局，平均策略按己方到达概率加权。D、E、F 留作实验对照。这个版本针对单个局面计算策略，没有全盘通用的模型权重。

程序只看本方的信息集。裁判保留真实暗子，首次移动公开，吃到暗子的身份只告诉吃子方。首轮每方两枚暗子，每层最多三个动作，截断到四个半回合。该版本只能在限定残局中评估。

- [计划](docs/plans/2026-12-16-jieqi.md)
- [首轮报告](output/jieqi-pilot/报告.md)
- [规则与信息集](src/jieqi_game.py)
- [训练与最佳应对](src/jieqi_experiment.py)

```powershell
python -B -m unittest discover -s src -v
python -B src/jieqi_experiment.py --output output/replay
python -B src/jieqi_diagnostics.py --pilot output/replay
```

复跑时使用新的输出目录。棋盘底层和子力常量由课程项目中的通用代码独立整理，后续只在这里维护揭棋。
