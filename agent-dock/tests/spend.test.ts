import { describe, expect, test } from 'claude-code/testing'

import {
  addUsd,
  budgetOf,
  isOverLimit,
  ledgerText,
  levelOf,
  limitsOf,
  mergeWindows,
  moneyText,
  monthLabelOf,
  monthOf,
  parseLedger,
  resetTextOf,
  spendDirOf,
  stepSpend,
  windowsOf,
} from '../hooks/spend'

describe('counting (spec 5.7)', () => {
  test('the first reading and a drop only set the baseline', () => {
    expect(stepSpend(null, 5)).toEqual({ lastUsd: 5, added: 0 })
    expect(stepSpend(5, 7.5)).toEqual({ lastUsd: 7.5, added: 2.5 })
    expect(stepSpend(7.5, 2)).toEqual({ lastUsd: 2, added: 0 })
    expect(stepSpend(2, 2)).toEqual({ lastUsd: 2, added: 0 })
  })

  test('sums stay tidy', () => {
    expect(addUsd(0.1, 0.2)).toBe(0.3)
  })

  test('over the limit: the 5-hour or the weekly window at 100% or more; a gateway spend limit does not count', () => {
    expect(isOverLimit([])).toBe(false)
    expect(isOverLimit([{ kind: 'five_hour', percentUsed: 99.9 }, { kind: 'seven_day', percentUsed: 61 }])).toBe(false)
    expect(isOverLimit([{ kind: 'five_hour', percentUsed: 100 }])).toBe(true)
    expect(isOverLimit([{ kind: 'seven_day', percentUsed: 104.5 }])).toBe(true)
    expect(isOverLimit([{ kind: 'spend_limit', percentUsed: 120 }])).toBe(false)
  })

  test('the budget option: a number of 0 or more, else 1000', () => {
    expect(budgetOf(250)).toBe(250)
    expect(budgetOf(0)).toBe(0)
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY, '300', undefined, true]) expect(budgetOf(bad)).toBe(1_000)
  })
})

describe('months and the ledger (spec 3.1)', () => {
  test('the local calendar month, and its label', () => {
    expect(monthOf(new Date(2026, 9, 31, 23, 59, 59).getTime())).toBe('2026-10')
    expect(monthOf(new Date(2026, 10, 1, 0, 0, 0).getTime())).toBe('2026-11')
    expect(monthLabelOf('2026-10')).toBe('Oct')
    expect(monthLabelOf('2027-01')).toBe('Jan')
  })

  test('the folder and the file', () => {
    expect(spendDirOf('C:/Users/X', '2026-10')).toBe('C:/Users/X/.claude/agent-dock/spend/2026-10')
    const text = ledgerText({ v: 1, sessionId: 'me', month: '2026-10', extraUsd: 37.2, updatedAt: 5 })
    expect(JSON.parse(text)).toEqual({ v: 1, sessionId: 'me', month: '2026-10', extraUsd: 37.2, updatedAt: 5 })
    expect(parseLedger(text)).toBe(37.2)
  })

  test('a file that is not a whole v1 entry counts as nothing (review focus 4)', () => {
    const bad = ['', '{', 'null', '[]', JSON.stringify({ v: 2, extraUsd: 1 }), JSON.stringify({ v: 1, extraUsd: -1 }), JSON.stringify({ v: 1, extraUsd: '3' }), JSON.stringify({ v: 1 })]
    for (const text of bad) expect(parseLedger(text)).toBe(null)
  })
})

describe('the windows (spec 5.7)', () => {
  test("a session's reading: each window, or null without one", () => {
    expect(limitsOf([])).toEqual({ fiveHour: null, sevenDay: null })
    expect(limitsOf([{ kind: 'five_hour', percentUsed: 42, resetsAt: 'R' }, { kind: 'seven_day', percentUsed: 18 }, { kind: 'spend_limit', percentUsed: 5 }])).toEqual({
      fiveHour: { percent: 42, resetsAt: 'R' },
      sevenDay: { percent: 18, resetsAt: '' },
    })
  })

  test('across sessions: the latest window, then its fullest reading; junk is no reading (review focus 4)', () => {
    expect(mergeWindows([])).toBe(null)
    expect(mergeWindows([null, 'x', { percent: '5', resetsAt: 'b' }, { percent: Number.NaN, resetsAt: 'b' }])).toBe(null)
    const early = { percent: 90, resetsAt: '2026-10-07T15:00:00Z' }
    expect(mergeWindows([early, { percent: 10, resetsAt: '2026-10-07T20:00:00Z' }, { percent: 12, resetsAt: '2026-10-07T20:00:00Z' }])).toEqual({ percent: 12, resetsAt: '2026-10-07T20:00:00Z' })
    expect(windowsOf([{ limits: { fiveHour: { percent: 40, resetsAt: 'b' }, sevenDay: null } }, {}, { limits: 'x' }, { limits: { fiveHour: { percent: 42, resetsAt: 'b' }, sevenDay: { percent: 18, resetsAt: 'c' } } }])).toEqual({
      fiveHour: { percent: 42, resetsAt: 'b' },
      sevenDay: { percent: 18, resetsAt: 'c' },
    })
  })
})

describe('figures for drawing (spec 5.7)', () => {
  test('money: cents under $100, then whole dollars with thousands commas', () => {
    expect(moneyText(0)).toBe('$0.00')
    expect(moneyText(37.2)).toBe('$37.20')
    expect(moneyText(99.99)).toBe('$99.99')
    expect(moneyText(412)).toBe('$412')
    expect(moneyText(1_042.1)).toBe('$1,042')
    expect(moneyText(1_000)).toBe('$1,000')
    expect(moneyText(1_234_567)).toBe('$1,234,567')
  })

  test('levels: subtle under 80, warning from 80, error from 100', () => {
    expect([79, 79.9, 80, 99.9, 100, 104].map(levelOf)).toEqual(['subtle', 'subtle', 'warning', 'warning', 'error', 'error'])
  })

  test('reset times in local time: a clock time for the 5-hour window, a day for the weekly one', () => {
    expect(resetTextOf('fiveHour', new Date(2026, 9, 7, 15, 10).toISOString())).toBe('3:10pm')
    expect(resetTextOf('fiveHour', new Date(2026, 9, 7, 0, 5).toISOString())).toBe('12:05am')
    expect(resetTextOf('fiveHour', new Date(2026, 9, 7, 12, 0).toISOString())).toBe('12:00pm')
    expect(resetTextOf('sevenDay', new Date(2026, 9, 12, 9, 0).toISOString())).toBe('Mon')
    expect(resetTextOf('fiveHour', '')).toBe('')
    expect(resetTextOf('sevenDay', 'not a date')).toBe('')
  })
})
