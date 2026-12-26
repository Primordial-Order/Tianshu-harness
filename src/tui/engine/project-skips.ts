import { resolve } from 'node:path'
import { onProjectSkip, type ProjectSkip } from '../../config/project-trust.js'

const labels: Record<ProjectSkip, string> = {
  hooks: '项目 hooks', 'project-instructions': '项目指令', 'project-state': '项目状态',
  skills: '项目技能', rules: '项目规则', commands: '项目命令', playbook: '项目教训库',
  presence: '在线状态', agents: '项目装配', plans: '项目计划', capsules: '项目胶囊',
}

/** The startup checks await independent loaders. End the batch at the first visible
 * response, workspace boundary or short timeout, whichever comes first. */
export function collectProjectSkips(cwd: () => string, emit: (line: string) => void) {
  const pending = new Set<ProjectSkip>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (!pending.size) return
    const items = Array.from(pending, item => labels[item])
    pending.clear()
    emit('未授信 · 已跳过' + items.join('、') + ' · /trust')
  }
  const off = onProjectSkip((kind, dir) => {
    if (resolve(dir) !== resolve(cwd())) return false
    if (!timer) {
      timer = setTimeout(flush, 250)
      timer.unref?.()
    }
    pending.add(kind)
    return true
  })
  return { flush, dispose: () => { off(); flush() } }
}
