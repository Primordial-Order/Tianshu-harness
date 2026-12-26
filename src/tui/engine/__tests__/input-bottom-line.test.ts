import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp } from './_harness.js'
import { captureLiveFrame, composerRule, type CapturedLiveFrame } from './_capture-frame.js'

const tick = () => new Promise(r => setTimeout(r, 20))

/** 取最近一帧的纯文本行序列（strip ANSI、去空行）。 */
function lastFrameLines(frame: CapturedLiveFrame): string[] {
  return frame.lines().filter(line => line.trim() !== '')
}

test('完整指标模式下下分隔线后只允许快捷键提示栏', async () => {
  const { app, stdin } = makeApp({ rows: 24 })
  app.glanceDensity = 'full'
  const frame = captureLiveFrame(app)
  app.onSubmit(() => {})

  // 触发渲染：提交一条消息
  app.setInput('hello')
  stdin.dataHandler!('\r')
  await tick()

  const lines = lastFrameLines(frame)
  const botIdx = lines.map(l => composerRule.test(l)).lastIndexOf(true)
  assert.ok(botIdx >= 0, `应能找到输入区下分隔线，帧行: ${lines.join(' | ')}`)
  const afterBot = lines.slice(botIdx + 1)
  // 2026-09-09 v3.16.1 起输入框下方允许 prompt footer 键位提示行
  // （prompt-footer.ts，对齐公开仓）；状态行/metrics 仍必须在输入框上方。
  const footerOnly = afterBot.every(l => /Ctrl\+J 换行|Ctrl\+O 历史/i.test(l))
  assert.ok(
    footerOnly,
    `输入框之后只允许键位提示 footer（状态行等应在输入框上方），实际: ${afterBot.join(' | ')}`,
  )
})

test('完整指标模式下状态行（metrics/权限模式）位于输入框上方', async () => {
  const { app, stdin } = makeApp({ rows: 24 })
  app.glanceDensity = 'full'
  const frame = captureLiveFrame(app)
  app.onSubmit(() => {})

  app.setInput('hello')
  stdin.dataHandler!('\r')
  await tick()

  const lines = lastFrameLines(frame)
  const botIdx = lines.map(l => composerRule.test(l)).lastIndexOf(true)
  assert.ok(botIdx >= 0)
  // 状态行特征：权限模式（auto-safe / plan / ask）在输入框上方
  const permIdx = lines.findIndex(l => l.includes('自动') || l.includes('监督') || l.includes('全自动') || l.includes('plan') || l.includes('ask'))
  if (permIdx >= 0) {
    assert.ok(permIdx < botIdx, `状态行（行 ${permIdx}）应在输入框（行 ${botIdx}）上方`)
  }
  // metrics 特征：⚡（effort）或模型名
  const metricsIdx = lines.findIndex(l => l.includes('⚡'))
  if (metricsIdx >= 0) {
    assert.ok(metricsIdx < botIdx, `metrics 行（行 ${metricsIdx}）应在输入框（行 ${botIdx}）上方`)
  }
})
