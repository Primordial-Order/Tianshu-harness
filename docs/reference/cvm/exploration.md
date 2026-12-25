---
title: 天枢 CVM：探索机制与证据反馈
type: reference
status: active
date: 2026-12-25
related: [README.md, exploration.en.md, ../cvm-cognitive-runtime.md, ../../CVM运行时对Agent模型的实证影响.md, ../../guides/cvm-exploration-lab.md]
tags: [cvm, runtime, evidence, exploration]
---

# 天枢 CVM：探索机制与证据反馈

[天枢 CVM 技术研究系列](README.md) · **03 / 03** · [上一篇](../../CVM运行时对Agent模型的实证影响.md) · [English](exploration.en.md) · [四个离线实验](../../guides/cvm-exploration-lab.md)

**天枢 Tianshu Harness** · 2026-12-25 · © 2026 Tianshu Contributors · [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/deed.zh-hans) · [引用本文](references.bib)

本文沿着 [CLI v3.37.8 公开源码](https://github.com/Primordial-Order/Tianshu-harness/tree/v3.37.8)追踪一次排序故障。输入、预期和事件均为教学数据，实验可以离线运行。

## 一次反例怎样改变下一步

有个排行榜只展示通过检查的前两名。输入依次为 X（99 分，未通过）、R（9 分）、B（8 分）、A（8 分）。同分时，先出现的人排在前面。程序返回了 R、A。

如果测试只问“是否返回两行”“分数是否降序”“是否排除了 X”，三项都会通过。**能区分正确实现和当前实现的观测，是第二个位置到底属于 B 还是 A。** 再把 B 和 A 的输入顺序交换一次，就能分辨程序是在保留先后顺序，还是恰好按名字排序。

这也是理解天枢认知虚拟机（CVM）的一个入口。模型决定下一次查什么，运行时保留目标、行动留下的事实和证据还欠缺的部分。每一层都可以单独查证。

## 从盘古到一次实际调用

[3.0 宣言](../../releases/manifesto-v3.0.0.md)回忆了 5 月 20 日的盘古计划。[早期实验记录](../../CVM运行时对Agent模型的实证影响.md)保存了一个有价值的反例，模型在分析阶段提出更稳妥的方案，执行时却可能丢掉关键约束。[CVM 设计文章](../cvm-cognitive-runtime.md)进一步讨论目标、证据和收敛。本篇从 3.37.8 的代码回答另一个问题，**运行时怎样把这些约束带到下一次行动？**

```mermaid
flowchart TD
    T["任务契约 · 要保留同分顺序"] --> D["模型选择下一次行动"]
    D --> O["工具执行并返回观察"]
    O --> E["记录事实、更新验证义务"]
    O --> P["估计进展、压力和观察质量"]
    E --> G{"还有可区分的结果吗？"}
    P --> G
    G -->|有| R["按需补证、复测或更换方法"]
    R --> D
    G -->|可以收尾| F["核对验收范围并披露缺口"]
```

图里是一条阅读路线。实际代码中，单次回复能发出多项工具调用，有的状态跨轮更新，有的检查只在候选结束时运行。图中的问题由多个组件共同处理。

| 时机 | 这一刻能知道什么 | 顺着公开代码读 |
|---|---|---|
| `preTurn` | 当前有哪些状态可用，哪些还缺样本 | [感知入口](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-perception.ts#L133)、[钩子装配](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/create-runtime-hooks.ts#L352) |
| `afterPerception` | 初步策略算出后，是否需要调节探索宽度等参数 | [新快照](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-perception.ts#L152)、[活力调节](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L182) |
| `postTool` | 一次具体调用读了什么、改了什么、哪里失败 | [工具事件](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L337)、[取证提醒](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/probe-discipline-hook.ts#L52) |
| `postTurn` | 整轮结束后才适合汇总的信号 | [轮末入口](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L341) |
| `postSession` | 会话级收尾和持久化 | [会话结束入口](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L345) |

[RuntimeHookSnapshot](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L34)描述钩子看到的状态，[RuntimeHookEffects](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L92)列出运行时允许它表达的作用。读一个钩子时，沿着“谁生成快照、谁调用 effect、谁消费结果”追下去。仅看装配顺序，无法判断同阶段的下一个钩子是否已经看到了新值。

## 1. 把目标和证据拆开

[TaskContract](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/task-contract.ts#L11)保留目标、范围和约束。[追问合并](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/task-contract.ts#L234)有专门入口。回到排行榜，用户追问“能不能快一些”时，原先的同分规则仍然影响验收。契约给了它一个持续存在的位置，抽取质量仍需用实际输入测试。

| 层次 | 例子 | 能回答的问题 |
|---|---|---|
| 任务契约 | 同分保留输入顺序 | 用户希望什么保持不变？ |
| 工具观察 | 对同一组输入，程序返回 R、A | 这次运行实际看见了什么？ |
| 文件断言 | 读取时发现排序器使用姓名作为次级键 | 哪个源码版本支持这条解释？ |
| 验证义务 | 先让边界样本失败，再在修复后重跑 | 我还需要什么证据才能声称修复？ |
| 用户验收 | 检查用户实际看到的名单 | 单元测试覆盖到了最终展示层吗？ |

[证据义务](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L62)用家族、结论和目标派生身份，保存状态、尝试、证据引用和下一动作。以一个已登记的 `bugfix` 为例，[验证事件处理](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L346)有几条值得亲手试的规则。

- 测试环境受阻不能证明缺陷已经复现。另一个无关目标测试失败也不能充当这次的失败样本。
- 关联测试先通过，只能记录一次尝试。观察到关联失败后再通过，才能沿这条路径将修复义务置为 `satisfied`。
- [目标匹配](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L321)会使用目标文件和命令中的路径或词干。它无法证明两次运行使用了相同输入和断言。贡献者写测试时要自己固定条件，并用一个相邻反例验证测试真的能失败。
- [验收义务](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L47)有独立核销路径。任意数量的单测都无法自动证明用户看到了正确结果。

**尚有验证义务时，某项结束检查也可能允许结束。** [自然结束判定](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L507)只评估一部分义务，[其他记录](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L58)还有各自的验证路径。这里返回 `allow` 只说明该检查没有要求追加一轮。要判断缺陷是否修复，需要再查对应的验证记录。[实验一](../../guides/cvm-exploration-lab.md#lab-1)把两个状态放在一起检查。

## 2. 一次小实验应该便宜，结果应该可以复查

### 原文入口让摘要可核对

长工具输出可能只展示末尾或错误附近的行。[输出存储](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L42)保存原文，[模型视图](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L97)在有可用路径时提示如何回读。终端的[展示视图](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L149)有自己的裁剪逻辑。如果预期名单只出现在被裁掉的前半段，先从原结果找那几行，通常比再次执行更能保留第一次的现场。

[有损否定事实检查](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/negative-fact-detector.ts#L64)会提示一些风险。另一个更底层的约束在[探针事件](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L449)中。标记为有损的观察只能记一次尝试。对要求交叉检查的义务，第二个工具还要匹配目标。两个工具可能仍共享错误输入，工具种类只是可测的近似指标。

### 给一次性探针留空间

比较两种同分处理方法只需要几行代码。把探索时的临时尝试与交付代码的修改分开记录，能让测试提醒集中在需要交付的改动上。

[EvidenceTracker.trackFileModified](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence.ts#L130)记录文件修改，并把文件验证状态设为待定。[临时探针](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence.ts#L71)与普通代码文件在编辑计数和既有验证记录的处理上有所区别。文件权限、沙箱与交付范围仍然有效。

### 什么会随改动失效

[工具执行管线](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/tool-pipeline.ts#L2088-L2094)在成功写入后通知证据跟踪器，并让[相关文件断言过期](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/claim-store.ts#L366)。这和现有验证记录过期是两种不同粒度的操作。修改排序器后，旧文件观察需要重读，之前返回 R、A 的那次执行仍是一条历史事实。要声明当前版本已修复，还要在新版本上重测。

## 3. 什么时候扩大探索，什么时候少说一句

天枢把感知、策略和消息分开。这个分层使贡献者可以先用确定的输入测试阈值，再决定是否需要真实模型实验。

### 同一个零，含义可能完全不同

[computeSensorium](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L321)同时输出量值和部分数据质量标记。没有预测样本时，动量可以是 0，质量是 `no-data`。有样本且全部失败时也可能是 0，质量是 `measured`。[computeStrategy](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L433)只会让有观测依据的低动量提高谨慎阈值。

[动量的计算](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L144)也保留了试错空间。窗口中九次正确、最后一次错误，动量仍是 0.9。做一次会失败的实验不必抹去此前九次观察。持续错误仍会压低窗口内的成功比例。

同理，旧字段 `confidence` 和 `verificationCoverage` 来自同一覆盖率。没有修改文件时[默认值是 1](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L199)，质量为 `vacuous`。它没有测量模型相信自己的程度。核查一次策略决策时，把数值和质量标志一起读。

| 信号 | 运行时考虑什么 | 值得检验的问题 |
|---|---|---|
| 探索宽度 | 复杂度与稳定性影响基础值，[好奇度](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L146)还可能[扩大探索范围](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L214) | 策略改变后，请求中实际出现了扩大搜索的建议吗？ |
| 谨慎程度 | 压力和有观测依据的低动量会影响谨慎阈值 | 哪个变化最终被[信号消费者](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/signal-consumer-hook.ts#L33)捕获？ |
| 认知季节 | [阶段判定](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/cognitive-season.ts#L32)综合考虑循环告警、近期压缩和稳定性 | 两种情况同时出现时，哪一个优先？ |
| 取证节奏 | [取证钩子](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/probe-discipline-hook.ts#L29)记录连续读取，并检查是否有行号、范围等具体依据 | 同批读取不同文件和跨轮重复读取同一个文件，会得到相同提醒吗？ |

[实验二](../../guides/cvm-exploration-lab.md#lab-2)固定压力和动量，只改变样本质量，观察谨慎阈值的变化。接着改变好奇度，比较探索宽度。

### 算过的分值，最后用到了吗

若模型连续五次读取不同文件，一律惩罚 `read_file` 可能压制合理探索。先看这项分值在当前版本怎样传递。

1. [工具评分](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L187)给每个候选生成 `epistemic`、`instrumental`、`contextual`。近期重复和工作集大小调整第三项。
2. [策略排序](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/policy-selection.ts#L29)将获取信息的价值和推进任务的价值分别乘以前两项，求和取负，再换算成概率。这里没有第三项。保持候选集不变，单独改变重复惩罚可以改变上下文分，却不改变这条排序路径的结果。
3. 规划状态会影响语言服务工具的第一项分值。用它作对照可以检验实验是否真的能抓到排序变化。[实验三](../../guides/cvm-exploration-lab.md#lab-3)同时测试这两条路径。
4. [文本渲染](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L384)会把展示权重取整，以减少微小变化对提示前缀的扰动。要测量模型实际选择某个工具的频率，仍需统计调用记录。

## 4. 从后台判定到模型实际可见

收到“建议没起作用”的报告，可以把调查分成四步。

| 要确认的事 | 查看哪里 | 如何解释 |
|---|---|---|
| 有候选吗 | [收敛信号](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/convergence-detector.ts#L455)、[发送门槛](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/convergence-emit-gate.ts#L45) | 目标新颖度、工具分布、错误等帮助发现停滞。冷却可能让候选暂时不发 |
| 内容怎么进入上下文 | [认知投影](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/cognitive-ledger.ts#L262)、[提示引擎](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/prompt/engine.ts#L1479) | 任务契约、验证义务和镜面进入投影。工具往返可能复用先前附录。代码重新算过策略，不能说明附录已刷新 |
| 构造好的请求里有吗 | [换路投递确认](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/decision-shift-delivery.ts#L34)、[调用处](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-step-producer.ts#L889) | 这类候选要匹配 ID、排除影子分组，并在消息中找到渲染结果。`request-built` 表示本地构造成功，服务端是否接受还要另查 |
| 下一步发生了什么 | [建议回读](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/advisory-readback.ts#L200)、工具结果和复测 | 一个行为命中跟踪条件只说明观察到预定义动作。仍要检查是否拿到了原先缺失的证据 |

[实验四](../../guides/cvm-exploration-lab.md#lab-4)演示如何得到三种不同的投递记录。这套确认逻辑专指换路候选，其他通道要分别核对。

运行时自己也要为占用的上下文负责。[附录记账](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-step-producer.ts#L893)区分实际写入和缓存复用。[认知帧](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/cognitive-frame.ts#L133)则保留判定时的事实及其质量。离线重放能回答固定输入下策略怎样变化，无法由此推断模型看到另一段话会怎样做。

## 5. 社区可以怎样检验一个改进

拿排行榜来做一次小规模贡献，先写明哪条观察能推翻你的改动。可以从下面任选一个问题。

| 问题 | 最小对照 | 可以从哪里开始 |
|---|---|---|
| 一批独立读取是否误触发了催促？ | 保持读取数相同，比较同一回复的不同文件和多轮重复的同一目标 | [取证钩子测试](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/probe-discipline-hook.test.ts) |
| 改了排序器以后，旧测量还有效吗？ | 对比修改实际代码和只改一次性探针。分别检查验证状态与文件断言 | [证据义务测试](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/evidence-obligation.test.ts)、[断言存储测试](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/__tests__/claim-store.test.ts) |
| 新建议能否到达请求？ | 让同一候选分别缺失、进入影子分组、正常进入请求 | [投递测试](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/decision-shift-delivery.test.ts) |

报告里给出版本、合成输入、预期差异、实际结果和还不能排除的解释。若主张某项策略能提高解题率，请固定模型与预算、跨任务重复，连同失败样本和耗时一起报告。公开讨论请使用最小复现，省去真实会话、客户文件、身份信息与凭证。

[贡献指南](../../../CONTRIBUTING.md) · [公开仓协作方式](../../../EXTERNAL-PRS.md) · [安全披露](../../../SECURITY.md) · [观测指标](../observability-harness.md)
