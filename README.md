# 揭棋 AI

本项目研究有限思考时间下的揭棋决策。我们自行实现多种搜索算法，用同一裁判、同一暗子布局、双方换色的整局对战检验棋力。成熟引擎上的迁移实验收在附录。

**主方法 v8** 用走法先验筛选值得深入的候选，展开一手暗子时枚举所有可能身份，按剩余数量计算期望，再选择分支继续推演。每步 25 ms 的本地测试中，v8 对自研 v7 机会节点 Alpha-Beta 得分率为 70%，对 v9 信息集蒙特卡洛树搜索为 90%，各 100 局。两组对手都使用相同的局面估值模型。v18 新增应手验证，暂未显示超过 v8 的优势。

[主实验报告](output/self18-report.md) · [自研研究计划](docs/plans/2026-12-18-selfplay.md) · [主搜索代码](src/focus.mjs) · [v7](src/chance.mjs) · [v9](src/ismcts-v9.mjs) · [逐局核验](scripts/check-self18.mjs)

全盘引擎使用本项目训练的模型。早期训练样本来自 Jieqifish 的 6,000 局自对弈，详见下方训练记录。上述对战只运行自研搜索和随附模型。

[v10 发布与实测](output/v10评测.md) · [v7–v9 训练记录](output/v9实验记录.md) · [v6 棋力与消融实验](output/v6评测.md) · [战术估值与筛选](src/tactics.mjs) · [v5 全盘评测与 v0 对照](output/全盘评测.md) · [搜索引擎](src/jep-ismcts.mjs) · [局部遗憾匹配](src/regret.mjs) · [网页服务](src/server.mjs)

## 本地对弈

需要 Node.js 22.12 或更高版本，测试使用 24.20.0。解压后在项目目录运行 `npm start`，打开 [本地棋盘](http://127.0.0.1:8790/)。v10 网页对弈使用随附规则和自训练权重，无需安装 Python 或外部引擎。Windows 也可双击 `play.cmd` 后打开上述地址。保持终端运行，按 Ctrl+C 停止。

默认执红对 v10，便于演示局部遗憾匹配。体验主方法请在「新对局」选 v8，也可选 v7、v9、v8flat 或 v18 做对照。先选棋子，再点绿色落点。深色和朱红色棋背上的小字表示首次走法，揭开后变成浅色明子。点击「新对局」可换边或调整单步时间。这里的版本指算法，未标定等级。悔棋保留原布局，可能记住已经看过的暗子，仅用于练习。导出棋谱保存己方可见的 JSON 记录。对局存于本地服务内存，重启、长时间闲置或超出会话上限会丢失。

## 复现与测试

新解压的项目，在跑赛场和测试前执行一次 `npm run setup`，让 npm 连接四个本地子包。残局复现实验需要 Python 3.10+ 标准库。每次跑比赛换一个新的输出目录。

```powershell
npm run setup
npm test
npm run conformance
npm run test:rules
node scripts/check-records.mjs
node scripts/check-self18.mjs
npm run match -- --a v8 --b v7 --games 100 --time 25 --jobs 8 --seed self18-main --grace 1500 --output output/replay-v8-v7
python -B src/compare_local.py --output output/adaptive-replay.json
npm run match -- --a v10 --b v6 --games 160 --time 25 --jobs 4 --seed q10-main --grace 5000 --output output/replay-v10
node scripts/audit.mjs --recheck-v5 holdout-v3 holdout-v4 holdout-v5d
node scripts/audit.mjs q6-main-v6-v5 q6-main-v6-v6always q6-main-v6-v6plain
```

对手可换成 v6mate、v6eval、v6plain、v6always、旧版引擎、上游 baseline、jieqifish 或 jieqizero。默认每局 260 个半回合，比赛脚本按时间和局数设置。弃权和超时会写入记录，须单独检查终局原因，不能仅凭退出状态判断比赛是否正常。不同引擎的搜索计数定义不同，应比较耗时、配对得分和终局原因。网页每步思考时间和快棋实验不同。

附加工具可用 `npm run gui` 开启上游分析界面，或用 `npm run arena` 开启上游赛场。二者都注册了多种自研引擎模式。分析界面可操作裁判布局，正常人机对局请使用 8790 端口的中文网页。

## 来源

[上游 jieqi v0.1.0](https://github.com/jun-cui/jieqi/tree/v0.1.0) 的 JavaScript 规则、JEP、裁判、附加界面和测试保留于 vendor/jieqi。未改动所选上游文件的实现。代码沿用 [MIT](vendor/jieqi/LICENSE) 及 [标准实现许可](vendor/jieqi/standard/LICENSE)，规范文档与 schema 按 [CC BY 4.0](vendor/jieqi/standard/LICENSE-DOCS.md) 署名。自研部分包括 src 中的搜索、遗憾更新、试验与服务，web 中的中文对弈页和 scripts 中的启动与核验程序。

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

## 附录 · 成熟引擎迁移与历史实验

[v17 信念分支预算实验](output/v17研究报告.md) · [v17 Fish 实战对照](output/v17-match-report.md)。离线结果涉及预算统计和顺序问题，仅作历史记录。实战尚无棋力提升证据。

[v16 策略网络与信念搜索](output/v16研究报告.md) · [研究计划](docs/plans/2026-12-17-v16.md) · [160 局复测](output/v16-policy-holdout/summary.json) · [Jieqifish 应手复核](output/v16/fish-replication.json)。研究版 v16p 对 v10 得分率 53.75%，尚未确认优势。网页默认仍为 v10。

[v15 搜索预算与独立复核](output/v15研究报告.md) · [442 题主验证](output/fish15-validation/analysis.json) · [590 题新布局复核](output/fish15-replication/analysis.json)。目前未确认棋力提升，默认版本不变。

[v14 对手视角、节点分配与整局计时研究](output/v14研究报告.md) · [复核数据](output/fish14-validation/analysis.json) · [120 局实战](output/fish14-clock/summary.json)

[私有信息研究计划](docs/plans/2026-12-17-fish-belief.md) · [v11–v13 实验、结论与复现](output/fish11研究报告.md) · [Rust 研究引擎](research/fish/src/main.rs)。研究分支依赖公开 Jieqifish，网页继续使用独立版 v10。

安装了 Jieqifish gen 172 后，网页可选原版引擎或联合实验模式。两者均依赖外部程序。

本机 external 目录已备好两款公开引擎及其权重。源码包不含外部可执行文件、第三方权重、Rust 工具链或 ONNX Runtime。其他电脑若要另跑外部对局，需从 [上游 v0.1.0](https://github.com/jun-cui/jieqi/releases/tag/v0.1.0) 分别构建 jieqifish 和 jieqizero，将程序及同名 .jnn 和 .jzn 放到 external 目录，Zero 需配套 ONNX Runtime。该目录的文件名和 SHA-256 在 [比赛脚本](src/tournament.mjs) 中定义。本机采用 GNU Rust，在纯英文目录构建，借助 ORT_LIB_LOCATION 和 ORT_PREFER_DYNAMIC_LINK=1 链接 CPU 运行库。
