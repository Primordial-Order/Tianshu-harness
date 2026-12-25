---
title: 天枢 CVM 探索机制离线实验 / Offline CVM lab
type: guide
status: active
date: 2026-12-25
related: [../reference/cvm/exploration.md, ../reference/cvm/exploration.en.md]
tags: [cvm, examples, testing]
---

# 用四个小实验读懂 CVM · Four offline CVM experiments

[天枢 CVM 技术研究系列 · Tianshu CVM Research](../reference/cvm/README.md) · [中文导读](../reference/cvm/exploration.md) · [English guide](../reference/cvm/exploration.en.md) · [文档中心 / Docs](../README.md)

**天枢 Tianshu Harness** · 2026-12-25 · © 2026 Tianshu Contributors

实验说明采用 [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/deed.zh-hans)。下面四段 JavaScript 示例代码采用 [Apache License 2.0](../../LICENSE)。

The [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/) license covers the explanatory text. Each of the four JavaScript examples is available under the [Apache License 2.0](../../LICENSE).

在天枢 [`v3.37.8`](https://github.com/Primordial-Order/Tianshu-harness/tree/v3.37.8) **公开源码根目录**运行，以下示例用 Node.js 24.22.2 验证。每段 JavaScript 独立导入公开的 TypeScript 文件，无需安装依赖、配置模型或访问网络。示例只在内存中传入合成数据。验证事件中的命令是字符串，示例不会启动它们。

Run from the **root of the public v3.37.8 source tree**. Tested with Node.js 24.22.2. Each JavaScript example stands alone and imports the public TypeScript files directly. No dependencies, model account or network access are required. All events are synthetic. Command strings in verification metadata are inert.

将一个代码块单独保存为根目录下一个新的 `.mjs` 文件，例如 `cvm-demo.mjs`，再按下面对应的方式运行。实验四使用了 TypeScript 参数属性，Node 24 需要转换选项，可能打印实验性功能警告。

Save one JavaScript block as a new `.mjs` file in the repository root, for example `cvm-demo.mjs`. Run the matching command below. Lab 4 uses TypeScript parameter properties, which require the transform flag on Node 24 and can produce an experimental warning.

| 实验 / Lab | 启动 / Run | 预期输出 / Expected output |
|---|---|---|
| [1 · 验证义务 / Evidence](#lab-1) | `node cvm-demo.mjs` | `R,A -> R,B satisfied` |
| [2 · 样本质量 / Sample quality](#lab-2) | `node cvm-demo.mjs` | `threshold 0.50 / 0.75, breadth 0.54 / 0.84, seasons OK` |
| [3 · 工具排序 / Tool ranking](#lab-3) | `node cvm-demo.mjs` | `context changed, top five unchanged, planning control changed` |
| [4 · 请求构造 / Request assembly](#lab-4) | `node --experimental-transform-types cvm-demo.mjs` | `not-in-request / holdout / request-built` |

## Lab 1

**复现缺陷和允许结束是两个判定。** 选出分数最高的两名合格者，同分保留输入顺序。两种排序的输出长度相同，边界成员不同。先比较返回的 ID，再把合成的受阻、无关失败、提前通过、关联失败和修复后通过按顺序送入[验证义务处理器](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L346)。最后加一个高风险的存在性问题作为对照。

**Reproducing a bug and allowing a finish are separate decisions.** Pick the top two eligible entries and keep the input order of ties. Compare IDs even when output lengths agree. Feed the [reducer](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L346) a blocked event, an unrelated failure, an early pass, a matching failure and a pass after repair. A separate high-risk existence question provides a control.

```js
// SPDX-FileCopyrightText: 2026 Tianshu Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import {
  emptyObligationStore, upsertObligation, applyVerificationEvent,
  evaluateFinalCandidate, hasRedEvidence
} from './src/agent/evidence-obligation.ts'

const input = [['X', 99, false], ['R', 9, true], ['B', 8, true], ['A', 8, true]]
const eligible = input.filter(row => row[2])
const ids = (compare, rows = eligible) => [...rows].sort(compare).slice(0, 2).map(row => row[0])
const byScore = (a, b) => b[1] - a[1]
const byName = (a, b) => byScore(a, b) || a[0].localeCompare(b[0], 'en')
const before = ids(byName)
const after = ids(byScore)
const expected = ['R', 'B']
assert.equal(before.length, expected.length)
assert.deepEqual(before, ['R', 'A'])
assert.deepEqual(after, expected)
const swapped = [eligible[0], eligible[2], eligible[1]]
assert.deepEqual(ids(byName, swapped), ['R', 'A'])
assert.deepEqual(ids(byScore, swapped), ['R', 'A'])

const target = 'rank.test.ts'
let store = upsertObligation(emptyObligationStore(), {
  family: 'bugfix', claim: 'Preserve tie order at the cutoff', risk: 'high', targets: [target]
})
function check(status, file = target) {
  store = applyVerificationEvent(store, {
    command: 'node --test ' + file, targetFiles: [file], status, scope: 'targeted'
  })
  const entry = store.obligations[0]
  return [entry.state, hasRedEvidence(entry), evaluateFinalCandidate(store).verdict]
}
const outcome = actual => actual.join() === expected.join() ? 'passed' : 'failed'
const pending = ['attempted', false, 'allow']
assert.deepEqual(check('blocked'), pending)
assert.deepEqual(check('failed', 'layout.test.ts'), pending)
assert.deepEqual(check('passed'), pending)
assert.deepEqual(check(outcome(before)), ['attempted', true, 'allow'])
assert.deepEqual(check(outcome(after)), ['satisfied', true, 'allow'])
console.log(before.join(), '->', after.join(), store.obligations[0].state)
const question = upsertObligation(store, {
  family: 'existence', claim: 'Does the report exist?', targets: ['report.csv'], risk: 'high'
})
assert.equal(evaluateFinalCandidate(question).verdict, 'continue_once')
```

试着只保留交换同分输入后的样本。两种实现都会通过，说明用例选择会决定验证能发现什么。这里把对照结果转换成合成事件，未测试真实命令解析器或用户界面。

Try keeping only the swapped input. Both implementations pass it. The choice of fixture determines which bugs the test can expose. This experiment supplies synthetic events directly and does not test command parsing or the UI.

## Lab 2

**缺样本和实测失败如何影响策略？** 先用[感知函数](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L321)算数据质量，再固定压力、稳定度和复杂度，分别改变动量质量和好奇度。最后验证压缩恢复与循环告警谁优先。

**How do missing data and measured failure affect a strategy?** Use the [perception function](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L321) to obtain quality labels. Hold pressure, stability and complexity constant while varying momentum quality and curiosity separately. Finally check how a loop alarm interacts with recent compaction.

```js
// SPDX-FileCopyrightText: 2026 Tianshu Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import { computeSensorium, computeStrategy } from './src/agent/sensorium.ts'
import { createVigorState, modulateStrategyByVigor } from './src/agent/vigor.ts'
import { classifySeason } from './src/agent/cognitive-season.ts'

const sense = predictions => computeSensorium({
  predictionAcc: { predictions, windowSize: 10, consecutiveCorrect: 0 },
  pressureResult: { ratio: 0.1, growthRate: 0, cvmOverheadRatio: 0 },
  evidenceState: { filesModified: 0, verifiedCount: 0 },
  toolCallHistory: [], pheromones: [], doomLevel: 'none'
})
assert.equal(sense([...Array(9).fill(true), false]).momentum, 0.9)
const empty = sense([])
assert.equal(empty.quality.confidence, 'vacuous')
assert.equal(empty.quality.momentum, 'no-data')
const s = { ...empty, pressure: 0.2, stability: 0.7, complexity: 0.8 }
const base = computeStrategy(s)
const observed = computeStrategy({ ...s, quality: sense([false]).quality })
assert.equal(base.commitThreshold, 0.5)
assert.equal(observed.commitThreshold, 0.75)
const curious = createVigorState({ curiosity: 0.8 })
const wider = modulateStrategyByVigor(base, curious, s)
assert.equal(base.explorationBreadth.toFixed(2), '0.54')
assert.equal(wider.explorationBreadth.toFixed(2), '0.84')

const state = { turn: 9, recentCompactTurn: null, sensoriumStability: 0.7, doomLevel: 'none' }
const season = overrides => classifySeason({ ...state, ...overrides }).season
assert.equal(season({}), 'wuwei')
assert.equal(season({ recentCompactTurn: 8 }), 'return')
assert.equal(season({ recentCompactTurn: 8, doomLevel: 'warn' }), 'reversal')
console.log('threshold 0.50 / 0.75, breadth 0.54 / 0.84, seasons OK')
```

把好奇度改成 0.6 试试。这里使用严格大于，最终宽度仍为 0.54。代码把好奇度直接传给调节器，未模拟完整的活力更新过程。

Try curiosity of exactly 0.6. A strict comparison leaves breadth at 0.54. The example supplies curiosity directly to the modulator and leaves the full vigor update outside the experiment.

## Lab 3

**分值变化会不会传给排序器？** 固定候选工具集合，先只改变注册过的工具的重复次数，再分别比较[工具分值](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L187)和[排序结果](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/policy-selection.ts#L65)。规划状态作为能改变结果的对照。

**Does a score change reach the ranking?** Hold the registered candidate set fixed and change only recent repetitions of a known tool. Compare [scores](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L187) and [ranking](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/policy-selection.ts#L65) separately. Planning mode supplies a positive control.

```js
// SPDX-FileCopyrightText: 2026 Tianshu Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import { computeAffordanceScores } from './src/agent/affordance.ts'
import { selectPolicy } from './src/agent/policy-selection.ts'

const state = {
  sensorium: null, vigor: null, season: 'genesis', thetaPhase: 'encoding',
  workingSetSize: 0, recentToolNames: []
}
const efe = { epistemicValue: 0.7, pragmaticValue: 0.2, noveltyBonus: 0.4, precision: 0.8 }
const a = computeAffordanceScores(state)
const b = computeAffordanceScores({ ...state, recentToolNames: Array(5).fill('read_file') })
const rank = scores => selectPolicy(efe, scores, { topK: 5 })
assert.ok(b.read_file.contextual < a.read_file.contextual)
assert.deepEqual(rank(a), rank(b))
const planning = computeAffordanceScores({ ...state, contractStatus: 'planning' })
assert.notDeepEqual(rank(a), rank(planning))
console.log('context changed, top five unchanged, planning control changed')
```

使用一个未注册的工具名会同时改变候选集合。若要测试重复惩罚，不能同时更换这个变量。

An unregistered tool name also changes the candidate set. Keep that variable fixed when isolating repetition.

## Lab 4

**候选有没有出现在本地构造的请求里？** 用三个最小请求测试[换路投递确认](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/decision-shift-delivery.ts#L34)。第二组故意让影子候选的文字也存在于消息里，检查影子标志是否仍然有效。

**Did the candidate reach the assembled request?** Exercise [shift confirmation](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/decision-shift-delivery.ts#L34) with three minimal request objects. The second deliberately includes the text of a shadow entry to check that the shadow flag still matters.

```js
// SPDX-FileCopyrightText: 2026 Tianshu Contributors
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import { DecisionShiftDelivery } from './src/agent/decision-shift-delivery.ts'
const events = []
const gate = new DecisionShiftDelivery(() => {}, event => events.push(event))
const hint = 'Check the order of tied rows [example-42]'
function attempt(content, shadow) {
  const candidateId = gate.registerConvergence(9, 'explore', 4, hint, 3)
  const request = { messages: [{ role: 'user', content }] }
  const ok = gate.confirm([{ candidateId, shadow }], request, {})
  return [ok, events.at(-1).reason]
}
assert.deepEqual(attempt('Continue', false), [false, 'not-in-request'])
assert.deepEqual(attempt(hint, true), [false, 'holdout'])
assert.deepEqual(attempt(hint, false), [true, 'request-built'])
console.log('not-in-request / holdout / request-built')
```

本地确认只覆盖请求构造。若要研究模型是否接受建议，还需分别检查服务端响应、下一批行动及其产生的证据。分享实验时使用合成数据即可。

This checks local request assembly. Evaluating adoption requires separate evidence from the provider response, subsequent actions and their results. Use synthetic inputs when sharing a reproducer.
