import type { DockAgent, DockAgentState, DockRecord, DockSpend, DockStatus } from '../types'
import { agoText, durationText, type Row } from './project'
import { zoneOf } from './record'
import { levelOf, moneyText, monthLabelOf, resetTextOf, WARN_PERCENT, type Window, type Windows } from './spend'

export const STATUS_LOOK: Record<DockStatus, { glyph: string; label: string; color: 'warning' | 'error' | 'suggestion' | 'success' }> = {
  'needs-you': { glyph: '◐', label: 'needs you', color: 'warning' },
  stuck: { glyph: '✖', label: 'stuck?', color: 'error' },
  'your-turn': { glyph: '○', label: 'your turn', color: 'suggestion' },
  working: { glyph: '●', label: 'working', color: 'success' },
}

export const UNRESPONSIVE_LOOK = { glyph: '⊘', label: 'unresponsive', color: 'inactive' } as const

export type RowLook = {
  glyph: string
  glyphColor: string
  name: string
  isBold: boolean
  statusLabel: string
  time: string
  meter: string
  meterColor: 'subtle' | 'warning' | 'error'
  percent: string
  flag: string
  isDim: boolean
  isSelf: boolean
}

export const miniMeterOf = (percent: number, threshold: number, width = 5): string => {
  const filled = Math.round(Math.min(1, Math.max(0, percent / Math.max(1, threshold))) * width)
  return '▓'.repeat(filled) + '░'.repeat(width - filled)
}

const clip = (text: string, width: number): string => (text.length <= width ? text : `${text.slice(0, Math.max(1, width - 1))}…`)

/** Columns a row takes beside its name: glyph, status, time, meter, percent, flag and the gaps. */
const FIXED_COLUMNS = 32

/** The widest a name is drawn: a wide inline pane leaves the rest of the row empty, so the (you) bar stays short. */
export const NAME_COLUMNS = 24

export const lookOf = (row: Row, now: number, bodyColumns: number): RowLook => {
  const record = row.record
  const look = row.isLive ? (STATUS_LOOK[record.status] ?? STATUS_LOOK.working) : UNRESPONSIVE_LOOK
  const { percent, threshold } = record.context
  const zone = zoneOf(percent, threshold)
  const prefix = row.isSelf ? '(you) ' : ''
  const nameWidth = Math.min(NAME_COLUMNS, Math.max(6, bodyColumns - FIXED_COLUMNS - prefix.length))
  return {
    glyph: look.glyph,
    glyphColor: look.color,
    name: `${prefix}${clip(record.name, nameWidth).padEnd(nameWidth)}`,
    isBold: row.isLive && record.status === 'needs-you',
    statusLabel: look.label,
    time: durationText(now - record.statusSince).padStart(3),
    meter: miniMeterOf(percent, threshold),
    meterColor: zone === 'over' ? 'error' : zone === 'warn' ? 'warning' : 'subtle',
    percent: `${percent}%`.padStart(4),
    flag: zone === 'over' ? '⚑' : ' ',
    isDim: !row.isLive,
    isSelf: row.isSelf,
  }
}

/** A record read from disk may lack optional fields: undefined counts as null. */
export const detailLinesOf = (record: DockRecord, now: number): string[] => {
  const lines: string[] = []
  const branch = record.branch ?? null
  const git = record.git ?? null
  if (branch !== null || git !== null) {
    lines.push(
      [branch === null ? 'no branch' : `branch ${branch}`, git && `↑${git.ahead} ↓${git.behind}`, git && `${git.dirty} changed`]
        .filter(part => typeof part === 'string' && part !== '')
        .join(' · '),
    )
  }
  if ((record.workingCopy ?? null) !== null) lines.push(String(record.workingCopy))
  const action = record.lastAction ?? null
  const last = action === null ? '' : ` · last: ${action.text} ${agoText(now - action.at)} ago`
  lines.push(`${record.detail ?? STATUS_LOOK[record.status]?.label ?? ''}${last}`)
  if ((record.lastDoc ?? null) !== null) lines.push(`handoff: ${record.lastDoc} (part ${record.part})`)
  return lines
}

/** How each agent state draws (spec 5.3): its glyph, its color, and whether the middle column is its time or its label. */
export const AGENT_LOOK: Record<DockAgentState, { glyph: string; label: string; color: 'success' | 'warning' | 'error' | 'suggestion' | 'inactive'; showsTime: boolean }> = {
  running: { glyph: '●', label: 'running', color: 'success', showsTime: true },
  'needs-you': { glyph: '◐', label: 'needs you', color: 'warning', showsTime: false },
  stuck: { glyph: '✖', label: 'stuck?', color: 'error', showsTime: false },
  waiting: { glyph: '◌', label: 'waiting', color: 'suggestion', showsTime: true },
  idle: { glyph: '○', label: 'idle', color: 'suggestion', showsTime: true },
  done: { glyph: '✓', label: 'done', color: 'inactive', showsTime: false },
  failed: { glyph: '✖', label: 'failed', color: 'error', showsTime: false },
  killed: { glyph: '✖', label: 'killed', color: 'error', showsTime: false },
  ended: { glyph: '–', label: 'ended', color: 'inactive', showsTime: false },
}

/** Most urgent first: a collapsed line takes the first one's glyph. */
const AGENT_RANK: readonly DockAgentState[] = ['needs-you', 'stuck', 'failed', 'killed', 'running', 'waiting', 'idle', 'done', 'ended']

export type AgentLook = {
  branch: string
  glyph: string
  glyphColor: string
  isBold: boolean
  isDim: boolean
  description: string
  middle: string
  /** True when the middle column is the agent's time (drawn dim), false when it is its state's label (drawn in its color). */
  isTime: boolean
  tools: string
}

/** Columns an agent line takes beside its description: indent, branch, glyph, middle column, tools and the gaps. */
const AGENT_FIXED_COLUMNS = 27

const toolsText = (count: number): string => `${count} ${count === 1 ? 'tool' : 'tools'}`

/** One agent line (spec 5.4): `   ├ ● find migrations      1m  12 tools`. The project view adds the type. */
export const agentLookOf = (agent: DockAgent, now: number, bodyColumns: number, o: { isLast: boolean; isRowLive: boolean; withType?: boolean }): AgentLook => {
  const look = AGENT_LOOK[agent.state]
  const width = Math.max(6, Math.min(NAME_COLUMNS + 2, bodyColumns - AGENT_FIXED_COLUMNS))
  const text = o.withType === true && agent.type !== '' && agent.type !== agent.description ? `${agent.description}  ${agent.type}` : agent.description
  return {
    branch: o.isLast ? '└' : '├',
    glyph: look.glyph,
    glyphColor: look.color,
    isBold: o.isRowLive && agent.state === 'needs-you',
    isDim: !o.isRowLive,
    description: clip(text, width).padEnd(width),
    middle: (look.showsTime ? agoText(now - agent.startedAt) : look.label).padStart(9),
    isTime: look.showsTime,
    tools: toolsText(agent.tools).padStart(9),
  }
}

/** A session's agents on one line, for a pane too short for all of them (spec 5.4): `3 agents · 1 needs you`. */
export const collapsedAgentsOf = (agents: readonly DockAgent[]): { glyph: string; glyphColor: string; text: string } => {
  const top = [...agents].sort((a, b) => AGENT_RANK.indexOf(a.state) - AGENT_RANK.indexOf(b.state))[0]
  const look = AGENT_LOOK[top?.state ?? 'running']
  const needsYou = agents.filter(agent => agent.state === 'needs-you').length
  const stuck = agents.filter(agent => agent.state === 'stuck').length
  const text = [`${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`, needsYou > 0 ? `${needsYou} needs you` : '', stuck > 0 ? `${stuck} stuck` : '']
    .filter(part => part !== '')
    .join(' · ')
  return { glyph: look.glyph, glyphColor: look.color, text }
}

/** An agent's second line in the project view: its detail and its last action, or null when it has neither. */
export const agentDetailOf = (agent: DockAgent, now: number): string | null => {
  const last = agent.lastAction === null ? '' : `last: ${agent.lastAction.text} ${agoText(now - agent.lastAction.at)} ago`
  const text = [agent.detail ?? '', last].filter(part => part !== '').join(' · ')
  return text === '' ? null : text
}

/** A piece of a drawn line, with its color. */
export type Segment = { text: string; color?: 'subtle' | 'warning' | 'error'; isDim?: boolean }

const lengthOf = (segments: readonly Segment[]): number => segments.reduce((sum, segment) => sum + segment.text.length, 0)

const budgetSegmentsOf = (spend: DockSpend): Segment[] => {
  const head = `extra ~${moneyText(spend.extraUsd)}`
  const month = monthLabelOf(spend.month)
  if (spend.budget <= 0) return [{ text: `${head} ${month}` }]
  const percent = Math.round((spend.extraUsd / spend.budget) * 100)
  return [{ text: `${head} / ${moneyText(spend.budget)} ${month} ` }, { text: `${miniMeterOf(spend.extraUsd, spend.budget)} ${percent}%`, color: levelOf(percent) }]
}

const windowSegmentsOf = (label: string, kind: 'fiveHour' | 'sevenDay', window: Window): Segment[] => {
  if (window === null) return [{ text: `${label} –`, isDim: true }]
  const percent = Math.round(window.percent)
  const reset = window.percent >= WARN_PERCENT ? resetTextOf(kind, window.resetsAt) : ''
  return [
    { text: `${label} ` },
    { text: `${miniMeterOf(window.percent, 100)} ${percent}%`, color: levelOf(window.percent) },
    ...(reset === '' ? [] : [{ text: ` ↻${reset}`, isDim: true }]),
  ]
}

const SEPARATOR: Segment = { text: ' · ', isDim: true }

/** The spend line (spec 5.7): one line where it fits `bodyColumns`, else the budget, then the windows. */
export const spendLinesOf = (spend: DockSpend, windows: Windows, bodyColumns: number): Segment[][] => {
  const budget = budgetSegmentsOf(spend)
  if (windows.fiveHour === null && windows.sevenDay === null) {
    const none: Segment[] = [{ text: 'limits: no reading yet', isDim: true }]
    return lengthOf(budget) + lengthOf([SEPARATOR]) + lengthOf(none) <= bodyColumns ? [[...budget, SEPARATOR, ...none]] : [budget, none]
  }
  const five = windowSegmentsOf('5h', 'fiveHour', windows.fiveHour)
  const week = windowSegmentsOf('wk', 'sevenDay', windows.sevenDay)
  const one = [...budget, SEPARATOR, ...five, SEPARATOR, ...week]
  return lengthOf(one) <= bodyColumns ? [one] : [budget, [...five, { text: '  ' }, ...week]]
}

/** One block of the pane's list: its own lines, and the lines it holds that a short pane can fold. */
export type FitBlock = { lines: number; extra: number; collapsedExtra: number }

export type Fit = { isCollapsed: boolean; shown: number; hidden: number; spare: number }

/**
 * What of the list fits `bodyRows` beside `fixedRows` (the header, the project buttons, the spend line), so the spend
 * line stays on screen (spec 5.4): every block as it is; else every block's extra folded to `collapsedExtra`; else the
 * first blocks that fit with one `+N more` line. `spare` is the rows left over, which a docked pane fills above the
 * spend line to put it on the pane's last rows.
 */
export const fitOf = (blocks: readonly FitBlock[], fixedRows: number, bodyRows: number): Fit => {
  const room = bodyRows - fixedRows
  const full = blocks.reduce((sum, block) => sum + block.lines + block.extra, 0)
  if (full <= room) return { isCollapsed: false, shown: blocks.length, hidden: 0, spare: room - full }
  const collapsed = blocks.reduce((sum, block) => sum + block.lines + block.collapsedExtra, 0)
  if (collapsed <= room) return { isCollapsed: true, shown: blocks.length, hidden: 0, spare: room - collapsed }
  let used = 1
  let shown = 0
  for (const block of blocks) {
    const size = block.lines + block.collapsedExtra
    if (used + size > room) break
    used += size
    shown += 1
  }
  return { isCollapsed: true, shown, hidden: blocks.length - shown, spare: Math.max(0, room - used) }
}
