import type { MeterPhase } from '../types'

export type Zone = 'calm' | 'warn' | 'over'

/** How far below the threshold the amber zone starts. */
export const WARN_SPAN = 10

export const zoneOf = (percent: number, threshold: number): Zone =>
  percent >= threshold ? 'over' : percent >= threshold - WARN_SPAN ? 'warn' : 'calm'

/** Theme colors per zone. */
export const ZONE_COLOR = { calm: 'subtle', warn: 'warning', over: 'error' } as const

/** The threshold from the manifest option: a whole number from 5 to 95, else 50. */
export const thresholdOf = (option: unknown): number => {
  if (option === undefined || option === '' || option === null) return 50
  const n = Number(option)
  return Number.isFinite(n) ? Math.min(95, Math.max(5, Math.round(n))) : 50
}

/** A bar `width` cells wide, filled against the threshold: full means time to hand off. */
export const barOf = (percent: number, threshold: number, width: number): string => {
  const cells = Math.max(0, Math.floor(width))
  const ratio = threshold > 0 ? Math.min(1, Math.max(0, percent / threshold)) : 1
  const filled = Math.round(ratio * cells)
  return '█'.repeat(filled) + '░'.repeat(cells - filled)
}

/** The bar's width for the band's columns: 14 cells when there is room, never under 4. */
export const barWidthFor = (bodyColumns: number): number => Math.max(4, Math.min(14, bodyColumns - 66))

/**
 * Failure reasons the person can act on, in their words. `nothing-to-fork`: a resumed session has sent no
 * request in this process, so `$.model.fork` has nothing to re-send until one reply has come back.
 */
const REASON_TEXT: Record<string, string> = {
  'nothing-to-fork': 'resumed session has no reply yet; send any message, then r',
}

/** The words after the figures: the handoff's phase while one runs, else what the zone means. */
export const noteOf = (zone: Zone, phase: MeterPhase, reason: string, lastDoc: string): string => {
  if (phase === 'queued') return 'handoff queued'
  if (phase === 'writing') return 'writing handoff…'
  if (phase === 'failed') return `handoff failed: ${reason === '' ? 'unknown' : (REASON_TEXT[reason] ?? reason)}`
  if (phase === 'done' && lastDoc !== '') return `continued from ${lastDoc}`
  return zone === 'over' ? 'past limit' : zone === 'warn' ? 'handoff soon' : ''
}

export const bandText = (percent: number, threshold: number, barWidth: number, note: string): string =>
  `ctx ${barOf(percent, threshold, barWidth)} ${percent}% / ${threshold}%${note === '' ? '' : `  · ${note}`}`
