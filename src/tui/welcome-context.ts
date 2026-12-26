import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { SessionPersist } from '../agent/session-persist.js'
import { STAR_DOMAINS } from '../agent/star-domain.js'
import { starDomainRegistry } from '../agent/star-domain-registry.js'
import { hasProjectInstructionFiles, isProjectTrusted } from '../config/project-trust.js'
import { SkillManagement } from '../skills/skill-management.js'

export interface WelcomeRecentSession {
  id: string
  title: string
  ageZh: string
  ageEn: string
  turnCount: number
}

export interface WelcomeEnvironmentInfo {
  gitBranch?: string
  domainName?: string
  domainGlyph?: string
  instructions?: {
    state: 'loaded' | 'untrusted' | 'missing'
    fileName?: 'AGENTS.md' | '.rivet.md'
  }
  mcpConnected?: number
  skillCount?: number
}

export interface WelcomeRuntimeContext {
  environment: WelcomeEnvironmentInfo
  recentSessions: WelcomeRecentSession[]
}

export interface CollectWelcomeContextDeps {
  cwd: string
  sessionId: string
  gitBranch?: string
  domainId?: string
  mcpManager?: { getStates: () => Array<{ status: string }> } | null
  now?: number
}

// Strip ANSI/OSC/CSI sequences, C0/C1 control bytes, and BiDi override codepoints.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT_RE = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g

export function sanitizeWelcomeText(raw: string): string {
  return stripVTControlCharacters(raw).replace(UNSAFE_TEXT_RE, ' ').replace(/\s+/g, ' ').trim()
}

export function formatCompactSessionAge(updatedAt: number, now = Date.now()): { zh: string; en: string } {
  if (!updatedAt || !Number.isFinite(updatedAt)) return { zh: '近期', en: 'recent' }
  const diffSec = Math.max(0, Math.floor((now - updatedAt) / 1000))
  if (diffSec < 60) return { zh: '刚刚', en: 'just now' }
  const min = Math.floor(diffSec / 60)
  if (min < 60) return { zh: `${min}m前`, en: `${min}m ago` }
  const hr = Math.floor(min / 60)
  if (hr < 24) return { zh: `${hr}h前`, en: `${hr}h ago` }
  const days = Math.floor(hr / 24)
  if (days === 1) return { zh: '昨天', en: 'yesterday' }
  return { zh: `${days}d前`, en: `${days}d ago` }
}

function resolveDomainBadge(domainId?: string): { name: string; glyph: string } | undefined {
  if (!domainId) return undefined
  for (const [id, domain] of Object.entries(STAR_DOMAINS)) {
    if (id === domainId || domain.name === domainId) {
      return { name: domain.name, glyph: domain.uiPersona.glyph }
    }
  }
  const custom = starDomainRegistry.list().find(d => d.id === domainId || d.name === domainId)
  return custom ? { name: custom.name, glyph: custom.uiPersona?.glyph ?? '◇' } : undefined
}

export function collectWelcomeRuntimeContext(deps: CollectWelcomeContextDeps): WelcomeRuntimeContext {
  const now = deps.now ?? Date.now()
  const domain = resolveDomainBadge(deps.domainId)
  const environment: WelcomeEnvironmentInfo = {
    ...(deps.gitBranch ? { gitBranch: sanitizeWelcomeText(deps.gitBranch) } : {}),
    ...(domain ? { domainName: domain.name, domainGlyph: domain.glyph } : {}),
  }

  const trusted = isProjectTrusted(deps.cwd)

  try {
    const hasAgents = existsSync(join(deps.cwd, 'AGENTS.md'))
    const hasRivet = existsSync(join(deps.cwd, '.rivet.md'))
    if (hasAgents || hasRivet || hasProjectInstructionFiles(deps.cwd)) {
      const fileName: 'AGENTS.md' | '.rivet.md' = hasAgents ? 'AGENTS.md' : '.rivet.md'
      environment.instructions = {
        state: trusted ? 'loaded' : 'untrusted',
        fileName,
      }
    } else {
      environment.instructions = { state: 'missing' }
    }
  } catch { /* fail-soft */ }

  try {
    const states = deps.mcpManager?.getStates()
    if (states) {
      environment.mcpConnected = states.filter(s => s.status === 'connected').length
    }
  } catch { /* fail-soft */ }

  try {
    const catalog = new SkillManagement().list(trusted ? deps.cwd : undefined)
    environment.skillCount = catalog.skills.filter(s => !s.shadowedBy).length
  } catch { /* fail-soft */ }

  let recentSessions: WelcomeRecentSession[] = []
  try {
    const list = SessionPersist.listMainSessions(deps.cwd)
    recentSessions = list
      .filter(s => s.id !== deps.sessionId && (s.turnCount ?? 0) > 0)
      .slice(0, 2)
      .map(s => {
        const cleaned = sanitizeWelcomeText(s.title ?? '')
        const age = formatCompactSessionAge(s.updatedAt ?? 0, now)
        return {
          id: s.id,
          title: cleaned || `#${sanitizeWelcomeText(s.id).slice(0, 8)}`,
          ageZh: age.zh,
          ageEn: age.en,
          turnCount: Math.max(1, Math.floor(s.turnCount ?? 1)),
        }
      })
  } catch { /* fail-soft */ }

  return { environment, recentSessions }
}
