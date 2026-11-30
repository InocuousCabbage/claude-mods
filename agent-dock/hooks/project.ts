import type { DockBoard, DockRecord, DockStatus } from '../types'
import { liveAgentsOf } from './agents'
import { baseOf, pathKey, relOf } from './paths'
import { livenessOf, zoneOf } from './record'

/** Folders whose child names an app: `apps/<area>`, `packages/<area>`, … */
export const CONTAINERS = ['apps', 'packages', 'services', 'libs', 'workspaces'] as const

export const projectOf = (cwd: string, workingCopy: string | null, mainCopy: string | null): { repo: string; area: string | null } => {
  if (workingCopy === null || mainCopy === null) return { repo: baseOf(cwd) || cwd, area: null }
  const segments = (relOf(cwd, workingCopy) ?? '').split('/').filter(segment => segment !== '')
  const at = segments.findIndex(segment => (CONTAINERS as readonly string[]).includes(segment.toLowerCase()))
  const area = (at >= 0 ? segments[at + 1] : undefined) ?? segments[0] ?? null
  return { repo: baseOf(mainCopy), area }
}

/**
 * The area to show after a move. At the root of a worktree no folder names an area, so a session that moved
 * there from an area of the same repo keeps it, and the project view still groups it with the sessions it left.
 */
export const keptAreaOf = (
  now: { cwd: string; workingCopy: string | null; mainCopy: string | null; area: string | null },
  before: { mainCopy: string | null; area: string | null } | null,
): string | null => {
  if (now.area !== null || before === null || before.area === null) return now.area
  if (now.workingCopy === null || now.mainCopy === null || before.mainCopy === null) return now.area
  const isWorktreeRoot = relOf(now.cwd, now.workingCopy) === '' && pathKey(now.workingCopy) !== pathKey(now.mainCopy)
  return isWorktreeRoot && pathKey(before.mainCopy) === pathKey(now.mainCopy) ? before.area : now.area
}

/** Lowercase, runs of anything but a-z and 0-9 become one dash, no dash at either end. */
export const slugOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

export const nameOf = (o: { override: string | null; branch: string | null; firstPrompt: string | null; cwd: string }): string => {
  if (o.override !== null && o.override !== '') return o.override
  if (o.branch !== null && o.branch !== 'main' && o.branch !== 'master') return o.branch.replace(/^agent\//, '')
  const words = slugOf(o.firstPrompt ?? '').split('-').filter(word => word !== '').slice(0, 4)
  if (words.length > 0) return words.join('-')
  return baseOf(o.cwd) || 'session'
}

export const durationText = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

export const agoText = (ms: number): string => (ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : durationText(ms))

export type Row = { record: DockRecord; isLive: boolean; isSelf: boolean }

export type Group = { key: string; label: string; rows: Row[] }

export const rowsOf = (board: Pick<DockBoard, 'now' | 'selfId' | 'records'>): Row[] =>
  board.records.flatMap(record => {
    const liveness = livenessOf(record, board.now)
    return liveness === 'gone' ? [] : [{ record, isLive: liveness === 'live', isSelf: record.sessionId === board.selfId }]
  })

export const groupKeyOf = (record: DockRecord): string => `${pathKey(record.mainCopy ?? record.cwd)}|${(record.project.area ?? '').toLowerCase()}`

export const groupLabelOf = (record: DockRecord): string =>
  record.project.area === null ? record.project.repo : `${record.project.repo} / ${record.project.area}`

const RANK: Record<DockStatus, number> = { 'needs-you': 0, stuck: 1, 'your-turn': 2, working: 3 }

const rowOrder = (a: Row, b: Row): number =>
  Number(!a.isLive) - Number(!b.isLive) || RANK[a.record.status] - RANK[b.record.status] || a.record.statusSince - b.record.statusSince

export const groupsOf = (rows: readonly Row[]): Group[] => {
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const key = groupKeyOf(row.record)
    const group = groups.get(key) ?? { key, label: groupLabelOf(row.record), rows: [] }
    group.rows.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
    .map(group => ({ ...group, rows: [...group.rows].sort(rowOrder) }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export type Counts = { total: number; agents: number; needsYou: number; stuck: number; nearHandoff: number }

export const countsOf = (rows: readonly Row[]): Counts => ({
  total: rows.length,
  agents: rows.filter(row => row.isLive).reduce((sum, row) => sum + liveAgentsOf(row.record).length, 0),
  needsYou: rows.filter(row => row.isLive && row.record.status === 'needs-you').length,
  stuck: rows.filter(row => row.isLive && row.record.status === 'stuck').length,
  nearHandoff: rows.filter(row => row.isLive && zoneOf(row.record.context.percent, row.record.context.threshold) !== 'calm').length,
})

export const headerText = (counts: Counts): string =>
  [
    String(counts.total),
    counts.agents > 0 ? `${counts.agents} ${counts.agents === 1 ? 'agent' : 'agents'}` : '',
    counts.needsYou > 0 ? `${counts.needsYou} needs you` : '',
    counts.stuck > 0 ? `${counts.stuck} stuck` : '',
    counts.nearHandoff > 0 ? `${counts.nearHandoff} near handoff` : '',
  ]
    .filter(part => part !== '')
    .join(' · ')
