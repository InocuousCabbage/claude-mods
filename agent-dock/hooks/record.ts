import type { DockHandoff, DockRecord } from '../types'

/** A record not written for this long shows as unresponsive. */
export const UNRESPONSIVE_MS = 30_000

/** A record not written for this long is deleted by whoever reads it. */
export const PRUNE_MS = 600_000

export type Liveness = 'live' | 'unresponsive' | 'gone'

const STATUSES: readonly string[] = ['working', 'needs-you', 'your-turn', 'stuck']

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'

const isPathOrNull = (value: unknown): boolean => value === null || typeof value === 'string'

/** A status file's record, or null for anything that is not a whole v1 record the dock can draw and the owner check can read. */
export const parseRecord = (text: string): DockRecord | null => {
  try {
    const value = JSON.parse(text) as unknown
    if (!isObject(value)) return null
    const { project, context } = value
    return value.v === 1 &&
      typeof value.sessionId === 'string' &&
      typeof value.name === 'string' &&
      typeof value.status === 'string' &&
      STATUSES.includes(value.status) &&
      typeof value.statusSince === 'number' &&
      typeof value.cwd === 'string' &&
      typeof value.startedAt === 'number' &&
      typeof value.updatedAt === 'number' &&
      isPathOrNull(value.workingCopy) &&
      isPathOrNull(value.mainCopy) &&
      typeof value.share === 'boolean' &&
      isObject(project) &&
      typeof project.repo === 'string' &&
      (project.area === null || typeof project.area === 'string') &&
      isObject(context) &&
      typeof context.percent === 'number' &&
      typeof context.threshold === 'number'
      ? (value as unknown as DockRecord)
      : null
  } catch {
    return null
  }
}

/** The amber zone starts this many percentage points below the threshold. */
export const WARN_SPAN = 10

export const zoneOf = (percent: number, threshold: number): 'calm' | 'warn' | 'over' =>
  percent >= threshold ? 'over' : percent >= threshold - WARN_SPAN ? 'warn' : 'calm'

export const livenessOf = (record: DockRecord, now: number): Liveness =>
  record.ended === true || now - record.updatedAt > PRUNE_MS ? 'gone' : now - record.updatedAt > UNRESPONSIVE_MS ? 'unresponsive' : 'live'

/** The dock's handoff phase: the meter's while a handoff runs, else due past the threshold. */
export const handoffOf = (meterPhase: string, percent: number, threshold: number): DockHandoff =>
  meterPhase === 'queued' || meterPhase === 'writing' || meterPhase === 'failed' || meterPhase === 'done'
    ? meterPhase
    : percent >= threshold
      ? 'due'
      : 'none'

export const fileNameOf = (sessionId: string): string => `${sessionId}.json`
