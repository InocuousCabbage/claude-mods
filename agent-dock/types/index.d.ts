export type DockStatus = 'working' | 'needs-you' | 'your-turn' | 'stuck'

export type DockHandoff = 'none' | 'due' | 'queued' | 'writing' | 'failed' | 'done'

/** A subagent's state as its session publishes it (spec 5.6). */
export type DockAgentState = 'running' | 'waiting' | 'idle' | 'needs-you' | 'stuck' | 'done' | 'failed' | 'killed' | 'ended'

/** One of a session's subagents, as its status file carries it (spec 3, 5.6). */
export type DockAgent = {
  id: string
  description: string
  type: string
  state: DockAgentState
  startedAt: number
  endedAt: number | null
  tools: number
  lastAction: { text: string; at: number } | null
  detail: string | null
}

/** One limit window's reading: how full it is, and when it resets (ISO 8601, '' when unknown); null with no reading. */
export type DockWindow = { percent: number; resetsAt: string } | null

/** A session's latest reading of the limit windows (spec 3, 5.7). */
export type DockLimits = { fiveHour: DockWindow; sevenDay: DockWindow }

/** The month's extra-usage spend as the dock draws it (spec 5.7). */
export type DockSpend = { month: string; extraUsd: number; budget: number }

/** One session's status file, `~/.claude/agent-dock/sessions/<sessionId>.json` (spec section 3). */
export type DockRecord = {
  v: 1
  sessionId: string
  continuedFrom: string | null
  part: number
  name: string
  startedAt: number
  cwd: string
  workingCopy: string | null
  mainCopy: string | null
  project: { repo: string; area: string | null }
  branch: string | null
  status: DockStatus
  statusSince: number
  detail: string | null
  lastAction: { text: string; at: number } | null
  context: { percent: number; threshold: number; handoff: DockHandoff }
  lastDoc: string | null
  git: { ahead: number; behind: number; dirty: number } | null
  share: boolean
  /** Optional: an older install writes none (spec 3). */
  agents?: DockAgent[]
  /** Optional: an older install writes none (spec 3). */
  limits?: DockLimits
  ended?: true
  updatedAt: number
}

export type DockBoard = { now: number; selfId: string; records: DockRecord[]; spend: DockSpend }

export type DockView = { project: string | null }

declare module 'claude-code' {
  interface PluginState {
    'agent-dock': { board: DockBoard; view: DockView; owner: string }
  }
}
