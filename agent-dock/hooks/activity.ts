import type { DockStatus } from '../types'
import { baseOf } from './paths'

/** A running turn with no activity for this long is stuck. */
export const STUCK_SILENCE_MS = 300_000

/** This many failed tool calls in a row is stuck. */
export const STUCK_FAILS = 3

export type Activity = {
  status: DockStatus
  since: number
  detail: string | null
  isTurnRunning: boolean
  lastActivityAt: number
  failStreak: number
  lastAction: { text: string; at: number } | null
}

export type ActivityEvent =
  | { kind: 'turn-start'; at: number }
  | { kind: 'tool-start'; at: number; tool: string; action: string }
  | { kind: 'tool-end'; at: number; tool: string; isError: boolean }
  | { kind: 'permission'; at: number; tool: string }
  | { kind: 'unblocked'; at: number }
  | { kind: 'turn-end'; at: number }
  | { kind: 'step'; at: number }
  /** `isError` is given only at a call's end: it counts toward the session's fail streak (spec 5.1). */
  | { kind: 'agent-activity'; at: number; action?: string; isError?: boolean }
  | { kind: 'tick'; at: number }

export const initialActivity = (at: number): Activity => ({
  status: 'your-turn',
  since: at,
  detail: null,
  isTurnRunning: false,
  lastActivityAt: at,
  failStreak: 0,
  lastAction: null,
})

/** Moves to a status, keeping `since` when nothing visible changed. */
const become = (activity: Activity, status: DockStatus, detail: string | null, at: number): Activity =>
  activity.status === status && activity.detail === detail ? activity : { ...activity, status, detail, since: at }

export const stepActivity = (activity: Activity, event: ActivityEvent): Activity => {
  switch (event.kind) {
    case 'turn-start':
      return become({ ...activity, isTurnRunning: true, lastActivityAt: event.at, failStreak: 0 }, 'working', null, event.at)
    case 'tool-start': {
      const next = { ...activity, lastActivityAt: event.at, lastAction: { text: event.action, at: event.at } }
      if (event.tool === 'AskUserQuestion') return become(next, 'needs-you', 'question', event.at)
      return next.status === 'needs-you' ? next : become(next, 'working', null, event.at)
    }
    case 'tool-end': {
      const failStreak = event.isError ? activity.failStreak + 1 : 0
      const next = { ...activity, lastActivityAt: event.at, failStreak }
      if (failStreak >= STUCK_FAILS && activity.status !== 'needs-you') return become(next, 'stuck', `last ${failStreak} tool calls failed`, event.at)
      return activity.isTurnRunning || activity.status === 'needs-you' ? become(next, 'working', null, event.at) : next
    }
    case 'permission':
      return become({ ...activity, lastActivityAt: event.at }, 'needs-you', `permission: ${event.tool}`, event.at)
    case 'unblocked':
      // The band draws again: the permission dialog is answered and the tool runs. Nothing else is undone.
      return activity.status === 'needs-you' && (activity.detail ?? '').startsWith('permission:')
        ? become({ ...activity, lastActivityAt: event.at }, 'working', null, event.at)
        : activity
    case 'turn-end':
      return become({ ...activity, isTurnRunning: false, lastActivityAt: event.at, failStreak: 0 }, 'your-turn', null, event.at)
    case 'step': {
      const next = { ...activity, lastActivityAt: event.at }
      return activity.status === 'stuck' && activity.failStreak < STUCK_FAILS ? become(next, 'working', null, event.at) : next
    }
    case 'agent-activity': {
      // An agent's call or chunk is the session's activity and its latest action, never the main loop's status (spec 5.1).
      const next = { ...activity, lastActivityAt: event.at, lastAction: event.action === undefined ? activity.lastAction : { text: event.action, at: event.at } }
      if (event.isError === undefined) return activity.status === 'stuck' && activity.failStreak < STUCK_FAILS ? become(next, 'working', null, event.at) : next
      const failStreak = event.isError ? activity.failStreak + 1 : 0
      const counted = { ...next, failStreak }
      if (failStreak >= STUCK_FAILS && activity.status !== 'needs-you') return become(counted, 'stuck', `last ${failStreak} tool calls failed`, event.at)
      if (activity.status === 'stuck') return become(counted, activity.isTurnRunning ? 'working' : 'your-turn', null, event.at)
      return counted
    }
    case 'tick': {
      const silent = event.at - activity.lastActivityAt
      if (!activity.isTurnRunning || activity.status === 'needs-you' || activity.status === 'stuck' || silent < STUCK_SILENCE_MS) return activity
      return become(activity, 'stuck', `no activity for ${Math.floor(silent / 60_000)}m`, event.at)
    }
  }
}

const firstWord = (text: string): string => text.trim().split(/\s+/)[0] ?? ''

/** A short "Tool target" line for the dock: a file's base name, a command's first word, a pattern. */
export const actionText = (tool: string, input: Readonly<Record<string, unknown>>): string => {
  const short = tool.startsWith('mcp__') ? (tool.split('__').pop() ?? tool) : tool
  const text = (key: string): string => {
    const value = input[key]
    return typeof value === 'string' ? value : ''
  }
  const target =
    text('file_path') !== '' ? baseOf(text('file_path'))
    : text('notebook_path') !== '' ? baseOf(text('notebook_path'))
    : text('command') !== '' ? baseOf(firstWord(text('command')))
    : text('pattern') !== '' ? text('pattern').slice(0, 24)
    : text('description') !== '' ? text('description').slice(0, 24)
    : ''
  return target === '' ? short : `${short} ${target}`
}
