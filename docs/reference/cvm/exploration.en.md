---
title: Tianshu CVM exploration and evidence feedback
type: reference
status: active
date: 2026-12-25
related: [README.md, exploration.md, ../cvm-cognitive-runtime.md, ../../CVM运行时对Agent模型的实证影响.md, ../../guides/cvm-exploration-lab.md]
tags: [cvm, runtime, evidence, exploration]
---

# Tianshu CVM exploration and evidence feedback

[Tianshu CVM Research](README.md#english) · **03 / 03** · [Previous article](../../CVM运行时对Agent模型的实证影响.md) · [中文](exploration.md) · [Four offline experiments](../../guides/cvm-exploration-lab.md)

**Tianshu Harness** · 2026-12-25 · © 2026 Tianshu Contributors · [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/) · [Cite this article](references.bib)

This article follows the public [CLI v3.37.8 source](https://github.com/Primordial-Order/Tianshu-harness/tree/v3.37.8). The ranking problem, inputs and events are synthetic. The experiments exercise the runtime offline.

## How a counterexample changes the next action

A leaderboard shows the two highest scores among eligible entries. Its inputs, in order, are X (99, ineligible), R (9), B (8) and A (8). Ties must retain input order. The program returns R and A.

Check the number of rows, descending scores and exclusion of X. All three checks pass. **Which ID occupies the second slot?** That observation distinguishes the intended behavior from the bug. Now swap the two tied inputs. The pair of cases exposes a secondary sort by name that could otherwise look correct by accident.

This is one way to understand the Cognitive Virtual Machine (CVM). The model chooses an action. The runtime keeps track of the task, the observations that action produced and the claims still in need of evidence. You can test those responsibilities separately.

## From Pangu to a single action

The [3.0 manifesto](../../releases/manifesto-v3.0.0.md) recalls the Pangu project on May 20. An [early experiment](../../CVM运行时对Agent模型的实证影响.md) describes a revealing failure. A model proposed a safer option during analysis and later lost a constraint during execution. The [CVM article](../cvm-cognitive-runtime.md) discusses the roles of goals, evidence and convergence. Here we follow a specific engineering question through the public code. **How does a constraint survive until the next decision?**

```mermaid
flowchart TD
    T["Task contract · keep tie order"] --> D["Model selects an action"]
    D --> O["Tool returns an observation"]
    O --> E["Record facts and update evidence obligations"]
    O --> P["Estimate progress, pressure and signal quality"]
    E --> G{"Can another observation distinguish the outcomes?"}
    P --> G
    G -->|Yes| R["Recover details, retest or change approach"]
    R --> D
    G -->|Ready to finish| F["Check acceptance scope and report gaps"]
```

The diagram is a reading guide. Several components share the decision in the diamond. A single reply can issue several tool calls. Some state spans turns, and some checks run only when the agent proposes to finish.

| Phase | What becomes knowable | Code to follow |
|---|---|---|
| `preTurn` | Available context and signals still lacking samples | [Perception entry](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-perception.ts#L133), [hook registration](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/create-runtime-hooks.ts#L352) |
| `afterPerception` | Whether the initial strategy needs an adjustment | [New snapshot](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-perception.ts#L152), [vigor modulation](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L182) |
| `postTool` | What a particular action read, changed or failed to do | [Tool event](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L337), [probe discipline](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/probe-discipline-hook.ts#L52) |
| `postTurn` | Signals best assessed at the end of a turn | [Turn boundary](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L341) |
| `postSession` | Session-wide wrap-up and persistence | [Session boundary](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L345) |

[RuntimeHookSnapshot](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L34) defines what a hook can observe. [RuntimeHookEffects](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/runtime-hooks.ts#L92) defines how it can affect the runtime. Follow the snapshot producer, the effect and its consumer. Registration order alone cannot establish whether another hook in the same phase has already seen an update.

## 1. Separate the goal from the evidence

[TaskContract](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/task-contract.ts#L11) carries an objective, scope and constraints. There is a specific [follow-up merge path](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/task-contract.ts#L234). If the user later asks for a faster implementation, tie order still matters. The contract gives that constraint a place to persist. Extraction quality still needs to be tested on actual inputs.

| Layer | Example | Question |
|---|---|---|
| Contract | Preserve input order for ties | What should remain true? |
| Tool observation | The program returned R and A | What happened on this run? |
| File claim | The inspected comparator used the name as a secondary key | Which source revision supports the explanation? |
| Evidence obligation | Fail the boundary case, then rerun it after the fix | What evidence would justify claiming a repair? |
| Acceptance | Inspect the leaderboard the user actually sees | Did a unit test reach the presentation layer? |

An [evidence obligation](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L62) has an identity derived from its family, claim and targets, along with state, attempts, evidence references and a required action. For an existing `bugfix` obligation, the [verification reducer](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L346) makes several useful distinctions.

- A blocked test cannot establish a reproduction. A failure on an unrelated target cannot supply this bug's failing case either.
- A matching pass before any matching failure records an attempt. A matching failure followed by a matching pass can satisfy the obligation through this path.
- [Target matching](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L321) uses file associations and paths or stems in the command. It cannot prove the input and assertion stayed identical. Keep both fixed across the repair and try an adjacent counterexample.
- [Acceptance](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L47) has its own settlement path. Running more unit tests alone cannot prove the final screen displays the correct rows.

A pending obligation may coexist with permission to finish. The [local evaluator](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L507) considers a subset of obligations. [Other evidence](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L58) has its own checks. An `allow` verdict here only means this check requested no additional turn. [Experiment 1](../../guides/cvm-exploration-lab.md#lab-1) compares this verdict with the state of the bug fix.

## 2. Make small experiments cheap and observations recoverable

### Trace a summary back to its source

Long output may show only a tail or the lines near an error. The [output store](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L42) can preserve the full result. The [model view](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L97) includes a recovery hint when a path is available. The terminal has a separate [UI view](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/tools/output-store.ts#L149). When the expected list was in an omitted section, reading that section preserves the original observation better than running a potentially stateful command again.

The [negative-fact guard](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/negative-fact-detector.ts#L64) can flag suspicious conclusions in incomplete output. In the [probe reducer](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence-obligation.ts#L449), a matching observation marked lossy counts only as an attempt. An obligation requiring a cross-check needs another tool on the same target. Two tools can share a mistaken input, so tool diversity is still a proxy for independence.

### Reserve room for a throwaway probe

It takes only a few lines to compare two tie-breaking rules. Tracking exploratory work separately helps keep test reminders focused on edits to the deliverable.

[EvidenceTracker.trackFileModified](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence.ts#L130) records the edit and marks file verification as pending. [Scratch probes](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/evidence.ts#L71) receive different treatment when the runtime updates the edit count and existing verification records. File access and delivery constraints still apply.

### Understand what expires

After successful writes, the [tool pipeline](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/tool-pipeline.ts#L2088-L2094) informs the evidence tracker and [expires claims tied to the affected files](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/claim-store.ts#L366). The two mechanisms work at different granularities. After a comparator edit, inspect its new contents. The old run returning R and A remains a historical observation. A claim about the current program needs a new run.

## 3. When to widen a search and when to stay quiet

Perception, strategy and message delivery live in separate components. You can test a threshold on fixed inputs before deciding whether a model experiment is warranted.

### Two zeroes with different meanings

[computeSensorium](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L321) provides quality labels alongside several measurements. Momentum can be zero with no predictions (`no-data`) or after observed failures (`measured`). Only measured low momentum raises the caution threshold in [computeStrategy](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L433).

The [momentum calculation](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L144) leaves room for exploration. With nine successes and a final failure in a ten-sample window, momentum is still 0.9. A useful failed experiment need not erase the previous observations. Persistent errors still lower the success fraction.

Likewise, the legacy `confidence` field and `verificationCoverage` share a source. When no files have been modified, [coverage defaults to one](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/sensorium.ts#L199) with quality `vacuous`. This says nothing about the model's subjective certainty. Inspect the value and its quality together.

| Signal | What the runtime considers | A question to test |
|---|---|---|
| Exploration breadth | Complexity and stability influence the starting value. [Curiosity](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L146) can [widen the search](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/vigor.ts#L214). | Did a change in strategy lead to a suggestion in the request? |
| Caution | Pressure and recent measured failures can raise the threshold. | Which change did the [signal consumer](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/signal-consumer-hook.ts#L33) observe? |
| Cognitive season | The [classifier](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/cognitive-season.ts#L32) takes loop warnings, recent compaction and stability into account. | Which condition takes precedence when two occur together? |
| Probe cadence | The [probe hook](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/hooks/probe-discipline-hook.ts#L29) tracks consecutive reads and checks for concrete references. | How do parallel reads compare with repeated visits to the same file? |

[Experiment 2](../../guides/cvm-exploration-lab.md#lab-2) holds pressure and momentum constant. Change only the quality flag and observe the caution threshold. Then change curiosity and compare exploration breadth.

### Which scores reach the ranking?

Five consecutive reads might be a perfectly useful survey of five different files. Before tuning a penalty, trace it to the consumer.

1. [Affordance scoring](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L187) produces `epistemic`, `instrumental` and `contextual` components for each candidate. Repetition and working-set size affect the third component.
2. [Policy selection](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/policy-selection.ts#L29) uses the negative weighted sum of the first two components to derive probabilities. With a fixed set of registered candidates, changing just the repetition penalty can change a contextual score while leaving this ranking unchanged.
3. Planning can boost the first component for language-server tools. It supplies a useful positive control. [Experiment 3](../../guides/cvm-exploration-lab.md#lab-3) tests both paths.
4. [Rendering](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/affordance.ts#L384) rounds the displayed weights to reduce small changes to the prompt prefix. To measure actual tool use, count calls.

## 4. Trace a signal all the way to a request

If someone reports that a suggestion had no effect, investigate four separate questions.

| Question | Inspect | Interpretation |
|---|---|---|
| Was there a candidate? | [Convergence signals](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/convergence-detector.ts#L455), [emission gate](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/convergence-emit-gate.ts#L45) | Target novelty, tool distribution and errors help identify stalls. A cooldown may suppress emission |
| Where did the message go? | [Cognitive projection](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/cognitive-ledger.ts#L262), [prompt engine](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/prompt/engine.ts#L1479) | The projection includes the contract, obligations and mirror. Tool exchanges can reuse an earlier appendix even after strategy has been recalculated |
| Was it in the assembled request? | [Shift confirmation](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/decision-shift-delivery.ts#L34), [caller](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-step-producer.ts#L889) | A shift needs a matching ID, a non-shadow entry and matching content in the messages. The local `request-built` record cannot prove provider acceptance |
| What happened next? | [Advisory readback](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/advisory-readback.ts#L200), tool results and retests | Matching an expected action tells us that the predicate fired. Check separately whether the missing evidence was obtained |

[Experiment 4](../../guides/cvm-exploration-lab.md#lab-4) shows three delivery outcomes. These checks apply specifically to decision shifts. Other channels have their own accounting.

The runtime also consumes some of the context it protects. [Appendix accounting](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/turn-step-producer.ts#L893) distinguishes new writes from cache reuse. A [cognitive frame](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/cognitive-frame.ts#L133) records the facts and quality available to the decision. Offline replay can test how a policy behaves on fixed inputs. Answering how a model would react to different wording requires a separate experiment.

## 5. Design a useful community contribution

State the observation that would disprove your change before running it. Here are three places to start.

| Question | Minimal comparison | Existing tests |
|---|---|---|
| Does an independent batch trigger an unnecessary prompt? | Compare several files in one reply with repeated visits to one target across replies. Hold the number of calls fixed | [Probe discipline](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/probe-discipline-hook.test.ts) |
| What expires after an edit? | Compare a change to actual code with a change to a scratch probe. Check verification state and file claims separately | [Evidence obligations](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/evidence-obligation.test.ts), [claim store](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/context/__tests__/claim-store.test.ts) |
| Can a suggestion reach the request? | Exercise missing text, a shadow entry and a delivered entry with the same message | [Decision shift delivery](https://github.com/Primordial-Order/Tianshu-harness/blob/25c259b9085771ead59211e11f04cfe92fdccf1b/src/agent/__tests__/decision-shift-delivery.test.ts) |

Include the version, synthetic inputs, expected difference, observed result and explanations you cannot yet rule out. For a claim about task success, keep the model and budget fixed, repeat across tasks and report failures and latency too. Share a minimal reproducer without real sessions, customer files, identity data or credentials.

[Contributing](../../../CONTRIBUTING.md) · [Working with the public repository](../../../EXTERNAL-PRS.md) · [Security reporting](../../../SECURITY.md) · [Observability](../observability-harness.md)
