import type { SessionRateLimit } from 'claude-code'

import { joinPath } from './paths'

/** How often a session sums the month's ledger folder (spec 5.7). */
export const SPEND_MS = 10_000

/** The budget when `/config` sets none, or sets one that is not a number of 0 or more. */
export const DEFAULT_BUDGET = 1_000

/** A window this full or more is spending extra usage. */
export const FULL_PERCENT = 100

/** From here a meter turns amber and a window shows when it resets. */
export const WARN_PERCENT = 80

export const budgetOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_BUDGET)

/** The local calendar month of a clock reading: `2026-10`. */
export const monthOf = (at: number): string => {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-10` → `Oct`. */
export const monthLabelOf = (month: string): string => MONTHS[Number(month.slice(5, 7)) - 1] ?? month

/** A month's ledger folder: `<home>/.claude/agent-dock/spend/<YYYY-MM>` (spec 3.1). */
export const spendDirOf = (home: string, month: string): string => joinPath(home, '.claude', 'agent-dock', 'spend', month)

/** One cost reading against the baseline: the first one (no baseline) and a drop only set the baseline. */
export const stepSpend = (lastUsd: number | null, usd: number): { lastUsd: number; added: number } =>
  lastUsd === null || usd < lastUsd ? { lastUsd: usd, added: 0 } : { lastUsd: usd, added: usd - lastUsd }

/** A sum of dollars, rounded to a millionth so the ledger never shows 0.30000000000000004. */
export const addUsd = (a: number, b: number): number => Math.round((a + b) * 1e6) / 1e6

const WINDOW_KINDS: readonly string[] = ['five_hour', 'seven_day']

/** True when the 5-hour or the weekly window is full: from then on what the session spends is extra usage. */
export const isOverLimit = (rateLimits: readonly Pick<SessionRateLimit, 'kind' | 'percentUsed'>[]): boolean =>
  rateLimits.some(window => WINDOW_KINDS.includes(window.kind) && window.percentUsed >= FULL_PERCENT)

/** One window's reading: how full, and when it resets (ISO 8601, '' when unknown); null with no reading. */
export type Window = { percent: number; resetsAt: string } | null

export type Windows = { fiveHour: Window; sevenDay: Window }

const windowOf = (rateLimits: readonly SessionRateLimit[], kind: string): Window => {
  const window = rateLimits.find(each => each.kind === kind)
  return window === undefined ? null : { percent: window.percentUsed, resetsAt: window.resetsAt ?? '' }
}

/** This session's reading of the two windows, as its status file's `limits` carries it (spec 3). */
export const limitsOf = (rateLimits: readonly SessionRateLimit[]): Windows => ({
  fiveHour: windowOf(rateLimits, 'five_hour'),
  sevenDay: windowOf(rateLimits, 'seven_day'),
})

const isWindow = (value: unknown): value is { percent: number; resetsAt: string } =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { percent?: unknown }).percent === 'number' &&
  Number.isFinite((value as { percent: number }).percent) &&
  typeof (value as { resetsAt?: unknown }).resetsAt === 'string'

/** The account's reading of one window from every session's: the latest window (`resetsAt`), then its fullest reading. */
export const mergeWindows = (readings: readonly unknown[]): Window => {
  const valid = readings.filter(isWindow)
  if (valid.length === 0) return null
  const latest = valid.reduce((a, b) => (b.resetsAt > a.resetsAt ? b : a)).resetsAt
  return valid.filter(window => window.resetsAt === latest).reduce((a, b) => (b.percent > a.percent ? b : a))
}

/** The windows to draw, from the records' `limits`; anything that is not a reading counts as none (spec 3). */
export const windowsOf = (records: readonly { limits?: unknown }[]): Windows => {
  const limits = records
    .map(record => record.limits)
    .filter((value): value is Record<string, unknown> => value !== null && typeof value === 'object')
  return { fiveHour: mergeWindows(limits.map(each => each.fiveHour)), sevenDay: mergeWindows(limits.map(each => each.sevenDay)) }
}

/** One ledger file (spec 3.1). */
export type LedgerEntry = { v: 1; sessionId: string; month: string; extraUsd: number; updatedAt: number }

export const ledgerText = (entry: LedgerEntry): string => `${JSON.stringify(entry, null, 2)}\n`

/** A ledger file's extra usage, or null for a file that is not a whole v1 entry (skipped, never deleted). */
export const parseLedger = (text: string): number | null => {
  try {
    const value = JSON.parse(text) as unknown
    if (value === null || typeof value !== 'object') return null
    const { v, extraUsd } = value as { v?: unknown; extraUsd?: unknown }
    return v === 1 && typeof extraUsd === 'number' && Number.isFinite(extraUsd) && extraUsd >= 0 ? extraUsd : null
  } catch {
    return null
  }
}

/** Dollars as the line draws them: cents under $100, then whole dollars with thousands commas. */
export const moneyText = (usd: number): string =>
  usd < 100 ? `$${usd.toFixed(2)}` : `$${String(Math.round(usd)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

/** A meter's color: subtle under 80%, warning from 80%, error from 100% (spec 5.3). */
export const levelOf = (percent: number): 'subtle' | 'warning' | 'error' => (percent >= FULL_PERCENT ? 'error' : percent >= WARN_PERCENT ? 'warning' : 'subtle')

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** When a window resets, in local time: `3:10pm` for the 5-hour window, `Mon` for the weekly one; '' when unknown. */
export const resetTextOf = (kind: 'fiveHour' | 'sevenDay', resetsAt: string): string => {
  const date = new Date(resetsAt)
  if (resetsAt === '' || Number.isNaN(date.getTime())) return ''
  if (kind === 'sevenDay') return DAYS[date.getDay()] ?? ''
  const hours = date.getHours()
  return `${hours % 12 === 0 ? 12 : hours % 12}:${String(date.getMinutes()).padStart(2, '0')}${hours < 12 ? 'am' : 'pm'}`
}
