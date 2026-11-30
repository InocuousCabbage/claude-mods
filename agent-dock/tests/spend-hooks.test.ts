import { describe, expect, mock, test } from 'claude-code/testing'

import type { SessionRateLimit } from 'claude-code'
import { pathKey } from '../hooks/paths'
import { ledgerText } from '../hooks/spend'
import { dockWorld, HOME, SESSION, SPEND_WRITES, spendOf, type DockWorld } from './fixtures'

const T1 = new Date(2026, 9, 15, 12, 0, 0).getTime()
const SPEND = `${HOME}/.claude/agent-dock/spend`
const OCT = `${SPEND}/2026-10`
const FULL: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-10-15T19:10:00Z' },
  { kind: 'seven_day', percentUsed: 61, resetsAt: '2026-10-19T13:00:00Z' },
]
const UNDER: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 40, resetsAt: '2026-10-15T19:10:00Z' }]
const ledgerAt = (world: DockWorld, path: string): { extraUsd: number } | null => {
  const text = world.files.get(pathKey(path))?.text
  return text === undefined ? null : (JSON.parse(text) as { extraUsd: number })
}
const spendFiles = (world: DockWorld): string[] => [...world.files.values()].map(file => file.path).filter(path => path.startsWith(SPEND))

describe('extra-usage spend (spec 5.7)', () => {
  test('spend under the limits, or with no cost reading, writes no ledger', async ($, on) => {
    const world = dockWorld(on)
    world.cost = 5
    world.rateLimits = UNDER
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 9
    await clock.advance(2_000)
    world.cost = undefined
    world.rateLimits = FULL
    await clock.advance(2_000)
    expect(spendFiles(world)).toEqual([])
  })

  test('spend while a window is full is extra usage; the first reading only sets the baseline', async ($, on) => {
    const world = dockWorld(on)
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    expect(spendFiles(world)).toEqual([])

    world.cost = 7.5
    await clock.advance(2_000)
    expect(JSON.parse(world.files.get(pathKey(`${OCT}/me.json`))?.text ?? '{}')).toEqual({ v: 1, sessionId: 'me', month: '2026-10', extraUsd: 2.5, updatedAt: T1 + 2_000 })
  })

  test('a drop in cost resets the baseline and counts nothing', async ($, on) => {
    const world = dockWorld(on)
    world.cost = 10
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 4
    await clock.advance(2_000)
    expect(spendFiles(world)).toEqual([])
    world.cost = 6
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(2)
  })

  test('after a /clear the first reading counts nothing, and the new id starts its own file (review focus 2)', async ($, on) => {
    const world = dockWorld(on)
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 8
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(3)

    world.sessionId = 'me-2'
    await $.session.end({ reason: 'clear', sessionId: 'me', resume: {} } as never)
    world.cost = 9
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me-2.json`)).toBe(null)
    world.cost = 9.5
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me-2.json`)?.extraUsd).toBe(0.5)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(3)
  })

  test('a reload adds to its own file', async ($, on) => {
    const world = dockWorld(on, { files: { [`${OCT}/me.json`]: ledgerText({ v: 1, sessionId: 'me', month: '2026-10', extraUsd: 3, updatedAt: T1 - 60_000 }) } })
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 6
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(4)
  })

  test('a reload whose own file cannot be read once keeps the recorded total and adds the new spend', async ($, on) => {
    const world = dockWorld(on, { files: { [`${OCT}/me.json`]: ledgerText({ v: 1, sessionId: 'me', month: '2026-10', extraUsd: 3, updatedAt: T1 - 60_000 }) } })
    world.deniedReads.add(pathKey(`${OCT}/me.json`))
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 6
    await clock.advance(2_000)
    expect(world.writes.filter(write => write.path.startsWith(SPEND))).toEqual([])
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(3)
    expect(world.uiLogs.filter(log => /^spend read failed: .*EACCES/.test(log.text))).toHaveLength(1)

    world.deniedReads.clear()
    world.cost = 7
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(5)
  })

  test('a half-written own file is not overwritten while it is retried; after 3 tries the session starts from 0', async ($, on) => {
    const world = dockWorld(on, { files: { [`${OCT}/me.json`]: '{' } })
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 6
    await clock.advance(2_000)
    expect(world.files.get(pathKey(`${OCT}/me.json`))?.text).toBe('{')
    expect(world.writes.filter(write => write.path.startsWith(SPEND))).toEqual([])

    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(1)
    expect(world.uiLogs.filter(log => /^spend read failed/.test(log.text))).toHaveLength(1)
  })

  test('spend after midnight on the 1st goes to the new month (review focus 3)', async ($, on) => {
    const world = dockWorld(on)
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: new Date(2026, 9, 31, 23, 59, 58).getTime() })
    await $.session.start(SESSION)
    world.cost = 6
    await clock.advance(2_000)
    expect(ledgerAt(world, `${SPEND}/2026-11/me.json`)?.extraUsd).toBe(1)
    expect(ledgerAt(world, `${OCT}/me.json`)).toBe(null)
  })

  test("the board carries the month's total over every file, a bad one skipped and kept, and the budget", { plugins: [SPEND_WRITES], options: { monthlyBudget: 250 } }, async ($, on) => {
    const world = dockWorld(on, {
      files: {
        [`${OCT}/hub.json`]: ledgerText({ v: 1, sessionId: 'hub', month: '2026-10', extraUsd: 30, updatedAt: T1 }),
        [`${OCT}/field.json`]: ledgerText({ v: 1, sessionId: 'field', month: '2026-10', extraUsd: 7.2, updatedAt: T1 }),
        [`${OCT}/junk.json`]: '{',
      },
    })
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    expect(spendOf(world)).toMatchObject({ month: '2026-10', budget: 250 })
    expect(spendOf(world)?.extraUsd).toBe(37.2)

    world.cost = 6
    await clock.advance(2_000)
    expect(spendOf(world)?.extraUsd).toBe(38.2)
    expect(world.files.has(pathKey(`${OCT}/junk.json`))).toBe(true)
  })

  test('a budget that is not a number of 0 or more is 1000', { plugins: [SPEND_WRITES], options: { monthlyBudget: -5 } }, async ($, on) => {
    const world = dockWorld(on)
    mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    expect(spendOf(world)).toEqual({ month: '2026-10', extraUsd: 0, budget: 1_000 })
  })

  test('a failed ledger write is logged once and retried on the next tick', async ($, on) => {
    const world = dockWorld(on)
    world.deniedWrites.add(pathKey(`${OCT}/me.json`))
    world.cost = 5
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    world.cost = 6
    await clock.advance(4_000)
    expect(spendFiles(world)).toEqual([])
    expect(world.uiLogs.filter(log => /^spend write failed: .*EACCES/.test(log.text))).toHaveLength(1)

    world.deniedWrites.clear()
    await clock.advance(2_000)
    expect(ledgerAt(world, `${OCT}/me.json`)?.extraUsd).toBe(1)
  })

  test('the first full window in a month goes to the debug log, once', async ($, on) => {
    const world = dockWorld(on)
    world.rateLimits = FULL
    const clock = mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    await clock.advance(6_000)
    expect(world.uiLogs.filter(log => log.to === 'debug' && log.text.includes('a limit window is full'))).toHaveLength(1)
  })

  test("the record carries this session's latest window reading", async ($, on) => {
    const world = dockWorld(on)
    world.rateLimits = UNDER
    mock.clock(on, { now: T1 })
    await $.session.start(SESSION)
    expect(world.record('me')?.limits).toEqual({ fiveHour: { percent: 40, resetsAt: '2026-10-15T19:10:00Z' }, sevenDay: null })
  })
})
