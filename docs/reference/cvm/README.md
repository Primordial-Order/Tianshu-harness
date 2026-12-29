---
title: 天枢 CVM 技术研究系列
type: reference
status: active
date: 2026-12-25
tags: [cvm, research, evidence]
related: [../cvm-cognitive-runtime.md, ../../CVM运行时对Agent模型的实证影响.md, exploration.md, exploration.en.md, ../../guides/cvm-exploration-lab.md]
---

# 天枢 CVM 技术研究系列

**天枢 Tianshu Harness** · Cognitive Virtual Machine Research · [English](#english) · [BibTeX](references.bib)

一个智能体在分析时发现了约束，动手时却把它丢了。人怎样知道这件事发生在哪一步？天枢的认知虚拟机（CVM）把任务目标、工具观察和验证记录留在模型之外，让人可以沿着一次行动复查。

## 三篇文章，三个问题

| 篇目 | 研究问题 | 能从中看到什么 |
| --- | --- | --- |
| **01　[认知运行时的理论框架](../cvm-cognitive-runtime.md)** | 为什么早先的判断会压过新证据？ | 从认知锚点坍缩假说出发，理解任务契约、证据与收敛如何配合。文末列出了有待验证的推论。 |
| **02　[同一模型的五项任务对照](../../CVM运行时对Agent模型的实证影响.md)** | 加入运行时干预后，执行行为发生了什么变化？ | 在 2026 年 5 月的试验中，A 组完成 4 项，B 组完成 5 项。第 3 项记录了模型提出异议后又放弃先前判断的过程。 |
| **03　[探索机制与证据反馈](exploration.md)** | 哪个观察能推翻一个看似合理的结果？ | 从排行榜同分次序出发，跟踪一次反例怎样进入验证记录，再检查一条建议有没有出现在实际构造的请求里。另有[英文版](exploration.en.md)。 |

第二篇记录一个模型在五项任务上的表现，样本不足以推断其他模型的成功率。第三篇用合成输入检查程序行为，读者可以逐项复算。

## 动手验证

打开[四个离线实验](../../guides/cvm-exploration-lab.md)，从第一个开始。给同分的 B 和 A 交换输入顺序，观察两种排序实现何时会得出相同的结果。这个小改动能解释，为什么一条通过的测试可能漏掉缺陷。

其余三个实验分别检查缺少样本时的判断、工具评分如何影响排序，以及建议是否进入请求。四个实验已在 [CLI v3.37.8](https://github.com/Primordial-Order/Tianshu-harness/tree/v3.37.8) 和 Node.js 24.22.2 上验证，无需模型账号。

## 署名与许可

系列署名为 **天枢 Tianshu Harness**。项目由 [Primordial-Order](https://github.com/Primordial-Order) 维护。© 2026 Tianshu Contributors。

- 系列导读、三篇文章的正文与原创图表、第三篇英文版和实验说明采用 [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/deed.zh-hans)。依此许可分享时，请保留署名、版权信息、原文与许可链接，限非商业用途，不分发改编版本。法定例外与限制不受影响。
- 实验中标有 `Apache-2.0` 的 JavaScript 代码和仓库源代码沿用 [Apache License 2.0](../../../LICENSE)。第三方材料保留各自的署名和许可。

引用时请选择相应篇目，写明系列署名、篇名、版本或日期及原文链接。可将[三篇文章的 BibTeX 条目](references.bib)导入文献管理器。

## English

**Tianshu CVM Research** examines how a coding agent can retain a constraint, test a claim and act on new evidence. The three articles use different kinds of evidence.

1. [A cognitive runtime for agents](../cvm-cognitive-runtime.md) (Chinese) introduces the anchor collapse hypothesis and explains how the runtime tracks goals and evidence.
2. [A five-task pilot](../../CVM运行时对Agent模型的实证影响.md) (Chinese) compares two configurations of one model. In task three, a concern raised during analysis fades during execution. The small sample limits what we can infer about other tasks and models.
3. [Exploration and evidence feedback](exploration.en.md) follows a tie-breaking bug through the public implementation. The [four offline experiments](../../guides/cvm-exploration-lab.md) use synthetic data and run without a model account.

**Credit** the series to **Tianshu Harness**. [Primordial-Order](https://github.com/Primordial-Order) maintains the project. © 2026 Tianshu Contributors. [BibTeX entries](references.bib) include the title, date and source of each article.

The series introduction, articles, original diagrams, English edition and lab prose are licensed under [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/). When sharing under this license, retain credit, copyright notices and links to the original and license. Share only for noncommercial purposes and do not distribute adaptations. Statutory exceptions and limitations still apply. The marked JavaScript examples and repository source code use the [Apache License 2.0](../../../LICENSE). Third-party material retains its own terms.
