import { displayToolInput, historyText } from '../ui-history.js'
import { outOfWorkspaceFilePaths } from '../../agent/tool-path-access.js'
import type { ApprovalResult } from '../../agent/approval-edit.js'
import type { KeyPress } from './input-handler.js'
import type { RiskExplanation } from '../../agent/risk-explain.js'

export interface PendingApproval {
  id: string
  name: string
  input: Record<string, unknown>
  runtimeContext?: Parameters<import('../../agent/loop-types.js').AgentCallbacks['onApprovalRequired']>[3]
  resolve: (result: ApprovalResult | boolean) => void
  /** 审批等待起点（Date.now()）。spinner 据此显示「等待审批 Ns」而非冒充思考。 */
  startMs: number
}

/**
 * Approval state manager — holds the approval state fields extracted from
 * TuiApp (W-B4). Key handling, rendering, and resolution logic stay in TuiApp;
 * this class only manages the pending state objects. (Intent is now a
 * non-blocking timeline note with no pending state.)
 */
export class ApprovalIntentController {
  private readonly approvals: PendingApproval[] = []

  get approvalPending(): PendingApproval | null { return this.approvals[0] ?? null }
  get approvalCount(): number { return this.approvals.length }
  private settled = 0
  get position(): string {
    const total = this.settled + this.approvalCount
    return total > 1 ? (this.settled + 1) + '/' + total : ''
  }
  deferred = false
  confirmationBlocked = true
  reviewed = false
  enqueue(approval: PendingApproval): void {
    if (!this.approvalCount) this.settled = 0
    this.approvals.push(approval)
    this.clearChoice()
  }
  shift(): PendingApproval | undefined {
    if (this.approvalCount) this.settled++
    const request = this.approvals.shift()
    if (!this.approvalCount) this.resetEditing()
    return request
  }
  clearChoice(): void { this.approvalOptionIndex = -1 }
  move(delta: -1 | 1): void {
    const choices = (this.riskExplanation || this.riskExplainPending ? 3 : 4) + Number(this.showRememberOption)
    this.approvalOptionIndex = this.approvalOptionIndex < 0
      ? (delta === 1 ? 0 : choices - 1)
      : (this.approvalOptionIndex + choices + delta) % choices
  }
  /** Return an effect only for this request. Selection and confirmation are distinct deliveries. */
  choose(key: KeyPress, singleKey: boolean, focused: boolean): 'approve' | 'remember' | 'decline' | 'edit' | 'explain' | 'detail' | undefined {
    if (key.name === 'ctrl_c') return 'decline'
    if (!focused || (!singleKey && key.name !== 'escape')) {
      this.clearChoice()
      return
    }
    const c = key.char.toLowerCase()
    if (key.name === 'up' || key.name === 'down') {
      this.move(key.name === 'up' ? -1 : 1)
    } else if (key.name === 'return') {
      const choice = this.approvalOptionIndex
      this.clearChoice()
      if (choice === 1) return 'decline'
      if (choice === 2) return 'edit'
      if (choice === 0 || (choice === 3 && this.showRememberOption)) {
        if (!this.confirmationBlocked) return choice === 0 ? 'approve' : 'remember'
      } else if (choice >= 0) return 'explain'
    } else if (c === 'y') this.approvalOptionIndex = 0
    else if (c === 'r' && this.showRememberOption) this.approvalOptionIndex = 3
    else {
      this.clearChoice()
      if (key.name === 'escape' || c === 'n') return 'decline'
      if (key.name === 'ctrl_e') return 'explain'
      if (c === 'e') return 'edit'
      if (c === 'v') return 'detail'
    }
  }

  async explain(explainer: (name: string, input: Record<string, unknown>) => Promise<RiskExplanation | null>, render: () => void): Promise<void> {
    const pending = this.approvalPending
    if (!pending || this.riskExplainPending || this.riskExplanation) return
    this.riskExplainPending = true
    this.riskExplainError = ''
    this.clearChoice()
    render()
    const input = pending.input
    const current = () => this.approvalPending === pending && pending.input === input
    try {
      const result = await explainer(pending.name, input)
      if (!current()) return
      if (result) this.riskExplanation = { ...result, lines: result.lines.map(historyText) }
      else this.riskExplainError = '模型未返回可用结果'
    } catch (error) {
      if (current()) this.riskExplainError = historyText(error instanceof Error ? error.message : String(error))
    } finally {
      if (current()) {
        this.riskExplainPending = false
        render()
      }
    }
  }

  drain(): PendingApproval[] { return this.approvals.splice(0) }
  activateCurrent(cwd?: string): boolean {
    const pending = this.approvalPending
    if (!pending) return false
    this.resetEditing()
    this.updateScope(cwd)
    return true
  }

  preview: Record<string, unknown> = {}
  masked = false
  pathGrant?: NonNullable<ReturnType<typeof outOfWorkspaceFilePaths>>

  /** Use the same path and grant calculation as the tool gate, only when the request changes. */
  updateScope(cwd?: string): void {
    const pending = this.approvalPending
    const input = pending?.input ?? {}
    this.preview = displayToolInput(input)
    this.masked = this.preview !== input
    this.pathGrant = cwd && pending ? outOfWorkspaceFilePaths(cwd, pending.name, pending.input) ?? undefined : undefined
    this.showRememberOption = !!this.pathGrant && !!pending &&
      ['read_file', 'write_file', 'edit_file', 'hash_edit'].includes(pending.name)
  }

  rejectAll(archive?: (request: PendingApproval) => void): void {
    const pending = this.drain()
    this.resetEditing()
    for (const approval of pending) {
      approval.resolve(false)
      archive?.(approval)
    }
  }

  private resetEditing(): void {
    this.preview = {}
    this.masked = false
    this.deferred = false
    this.editedInput = undefined
    this.approvalEditMode = false
    this.approvalEditError = ''
    this.resetRiskExplanation()
  }

  approvalEditMode = false
  approvalEditError = ''
  editedInput?: Record<string, unknown>
  /**
   * 审批选项列表的光标行。0 批准 / 1 拒绝 / 2 编辑 JSON；`showRememberOption`
   * 时 3 为「批准并记住此目录」；无风险解释行时末项为「解释风险」。
   */
  approvalOptionIndex = -1
  /**
   * 当前待批项是否涉及工作区外路径（read/write/edit/hash_edit 且目标不在
   * cwd 下）。为 true 时选项表插入「批准并记住此目录」——记住把目录授权
   * 持久化到本工作区存储，下次会话不再重复询问。
   */
  showRememberOption = false

  /** 风险解释（Ctrl+E 按需拉取，绝不预生成）。三态：未请求 / 在途 / 有结果。 */
  riskExplanation: RiskExplanation | null = null
  riskExplainPending = false
  riskExplainError = ''

  /** 换一个待批项时清空解释——上一条命令的风险结论套在新命令上是危险的误导。 */
  resetRiskExplanation(): void {
    this.riskExplanation = null
    this.riskExplainPending = false
    this.riskExplainError = ''
    this.clearChoice()
    this.reviewed = false
    this.confirmationBlocked = true
    this.showRememberOption = false
    this.pathGrant = undefined
  }
}
