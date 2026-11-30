import { describe, expect, mock, test } from 'claude-code/testing'

import type { SessionRateLimit } from 'claude-code'
import type { DockAgent } from '../types'
import { groupKeyOf } from '../hooks/project'
import { ledgerText } from '../hooks/spend'
import { fitOf, miniMeterOf, spendLinesOf, type Segment } from '../hooks/view'
import { agentOf, DIR, dockWorld, HOME, PANE, recordOf, REPO, SESSION } from './fixtures'

const SURFACES = ['terminal', 'desktop'] as const
const T0 = new Date(2026, 9, 15, 12, 0, 0).getTime()
const OCT = `${HOME}/.claude/agent-dock/spend/2026-10`
const SPEND = { month: '2026-10', extraUsd: 37.2, budget: 1_000 }
const FIVE = { percent: 100, resetsAt: new Date(2026, 9, 15, 15, 10).toISOString() }
const WEEK = { percent: 61, resetsAt: new Date(2026, 9, 19, 9, 0).toISOString() }
const textOf = (line: Segment[] | undefined): string => (line ?? []).map(segment => segment.text).join('')
const BUDGET_LINE = `extra ~$37.20 / $1,000 Oct ${miniMeterOf(37.2, 1_000)} 4%`

describe('the spend line (spec 5.7)', () => {
  test('two lines at 46 columns, one where it fits', () => {
    expect(spendLinesOf(SPEND, { fiveHour: FIVE, sevenDay: WEEK }, 46).map(textOf)).toEqual([BUDGET_LINE, `5h ▓▓▓▓▓ 100% ↻3:10pm  wk ${miniMeterOf(61, 100)} 61%`])
    expect(spendLinesOf(SPEND, { fiveHour: FIVE, sevenDay: WEEK }, 120).map(textOf)).toEqual([`${BUDGET_LINE} · 5h ▓▓▓▓▓ 100% ↻3:10pm · wk ${miniMeterOf(61, 100)} 61%`])
  })

  test('colors: subtle under 80, warning from 80, error from 100; the reset time from 80', () => {
    const at = (percent: number) => spendLinesOf(SPEND, { fiveHour: { ...FIVE, percent }, sevenDay: null }, 46)[1] ?? []
    expect(at(79).find(segment => segment.text.endsWith('79%'))?.color).toBe('subtle')
    expect(at(79).some(segment => segment.text.includes('↻'))).toBe(false)
    expect(at(80).find(segment => segment.text.endsWith('80%'))?.color).toBe('warning')
    expect(at(80).some(segment => segment.text === ' ↻3:10pm')).toBe(true)
    expect(at(100).find(segment => segment.text.endsWith('100%'))?.color).toBe('error')
  })

  test('over budget in error; a budget of 0 hides the meter', () => {
    const over = spendLinesOf({ ...SPEND, extraUsd: 1_042.1 }, { fiveHour: FIVE, sevenDay: WEEK }, 46)[0]
    expect(textOf(over)).toBe('extra ~$1,042 / $1,000 Oct ▓▓▓▓▓ 104%')
    expect(over?.find(segment => segment.text.endsWith('104%'))?.color).toBe('error')
    expect(textOf(spendLinesOf({ ...SPEND, budget: 0 }, { fiveHour: FIVE, sevenDay: WEEK }, 46)[0])).toBe('extra ~$37.20 Oct')
  })

  test('no reading: limits: no reading yet; one window missing: –', () => {
    expect(spendLinesOf(SPEND, { fiveHour: null, sevenDay: null }, 46).map(textOf)).toEqual([BUDGET_LINE, 'limits: no reading yet'])
    expect(textOf(spendLinesOf(SPEND, { fiveHour: null, sevenDay: WEEK }, 46)[1])).toBe(`5h –  wk ${miniMeterOf(61, 100)} 61%`)
  })
})

describe('fitting the pane (spec 5.4)', () => {
  test('everything fits: nothing collapses, and the rest is spare', () => {
    expect(fitOf([{ lines: 1, extra: 3, collapsedExtra: 1 }, { lines: 2, extra: 0, collapsedExtra: 0 }], 4, 20)).toEqual({ isCollapsed: false, shown: 2, hidden: 0, spare: 10 })
  })

  test('too tall: the extra lines collapse first', () => {
    expect(fitOf([{ lines: 1, extra: 5, collapsedExtra: 1 }, { lines: 1, extra: 4, collapsedExtra: 1 }], 4, 10)).toEqual({ isCollapsed: true, shown: 2, hidden: 0, spare: 2 })
  })

  test('still too tall: trailing blocks give way to one +N more line', () => {
    const blocks = Array.from({ length: 6 }, () => ({ lines: 1, extra: 2, collapsedExtra: 1 }))
    expect(fitOf(blocks, 4, 10)).toEqual({ isCollapsed: true, shown: 2, hidden: 4, spare: 1 })
  })

  test('a pane too small for any block shows only +N more', () => {
    expect(fitOf([{ lines: 1, extra: 0, collapsedExtra: 0 }], 5, 4)).toEqual({ isCollapsed: true, shown: 0, hidden: 1, spare: 0 })
  })
})

const hubRecord = (agents: DockAgent[]) => recordOf({ sessionId: 'hub', name: 'product-campaign', status: 'needs-you', detail: 'permission: Bash', updatedAt: T0, agents })
const fieldRecord = recordOf({ sessionId: 'field', name: 'field-preserve', status: 'your-turn', cwd: `${REPO}/Claude/workspaces/dedupe-tool`, project: { repo: 'storefront-repo', area: 'dedupe-tool' }, updatedAt: T0 })
const seed = (agents: DockAgent[] = []) => ({ [`${DIR}/hub.json`]: JSON.stringify(hubRecord(agents)), [`${DIR}/field.json`]: JSON.stringify(fieldRecord) })
const many = (count: number) => Array.from({ length: count }, (_, n) => agentOf({ id: `a${n}`, description: `task ${n}`, state: n === 0 ? 'needs-you' : 'running', detail: n === 0 ? 'permission: Bash' : null, startedAt: T0 - 1_000 }))

describe('the spend line in the pane', () => {
  test('docked: the spend line sits on the last rows, below a spacer', async ($, on) => {
    dockWorld(on, { files: seed() })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      // 40 rows: header 1, two project buttons, the rule and two spend lines are fixed (6); hub 1, field 1 and this session 2 (its owner warning).
      expect((await ui.findAll({ type: 'Box' })).some(box => box.props.height === 40 - 6 - 4)).toBe(true)
      const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts.at(-1)).toBe('limits: no reading yet')
      expect(texts).toContain('─'.repeat(46))
      await ui.unmount()
    }
  })

  test('inline: the spend line follows the last row, with no spacer', async ($, on) => {
    dockWorld(on, { files: seed() })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, placement: 'inline' } })
      expect((await ui.findAll({ type: 'Box' })).some(box => box.props.height !== undefined)).toBe(false)
      await ui.unmount()
    }
  })

  test("the line shows the month's total and the windows", async ($, on) => {
    const world = dockWorld(on, {
      files: {
        ...seed(),
        [`${OCT}/hub.json`]: ledgerText({ v: 1, sessionId: 'hub', month: '2026-10', extraUsd: 30, updatedAt: T0 }),
        [`${OCT}/field.json`]: ledgerText({ v: 1, sessionId: 'field', month: '2026-10', extraUsd: 7.2, updatedAt: T0 }),
      },
    })
    const full: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 100, resetsAt: FIVE.resetsAt }, { kind: 'seven_day', percentUsed: 61, resetsAt: WEEK.resetsAt }]
    world.rateLimits = full
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts).toContain('extra ~$37.20 / $1,000 Oct ')
      expect(texts).toContain(`${miniMeterOf(37.2, 1_000)} 4%`)
      expect((await ui.find({ type: 'Text', text: /^▓▓▓▓▓ 100%$/ }))?.props.color).toBe('error')
      expect(texts).toContain(' ↻3:10pm')
      await ui.unmount()
    }
  })

  test('a short pane collapses agent lines first, then cuts trailing rows; every project stays reachable', async ($, on) => {
    dockWorld(on, { files: seed(many(4)) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      // 12 rows less 6 fixed leaves 6. Full: field 1 + hub 1 + 4 agent lines + this session 2 = 8, too many; collapsed: 1 + 2 + 2 = 5.
      const short = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 12 } } })
      const collapsed = (await short.findAll({ type: 'Text' })).map(text => text.text)
      expect(collapsed).toContain(' 4 agents · 1 needs you')
      expect(collapsed.some(text => text.startsWith(' task 1'))).toBe(false)
      await short.unmount()

      const tiny = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 9 } } })
      const texts = (await tiny.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts).toContain('+2 more · Tab to a project')
      expect(texts.at(-1)).toBe('limits: no reading yet')
      expect((await tiny.findAll({ type: 'Button' })).map(button => button.props.label)).toEqual(['storefront-repo / customer-workspace', 'storefront-repo / dedupe-tool'])
      await tiny.unmount()
    }
  })

  test('a fan-out of 12 agents in an ordinary docked pane keeps the spend line on screen (review focus 1)', async ($, on) => {
    dockWorld(on, { files: seed(many(12)) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 16 } } })
      const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts).toContain(' 12 agents · 1 needs you')
      expect(texts.some(text => text.includes('more'))).toBe(false)
      expect(texts.at(-1)).toBe('limits: no reading yet')
      await ui.unmount()
    }
  })

  test("the project view keeps the spend line, dropping agents' second lines first", async ($, on) => {
    dockWorld(on, { files: seed(many(3)) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      // 16 rows less 4 fixed (the back row, the rule, two spend lines) leaves 12. Full: hub 1 + 3 detail lines + 3 agent
      // lines + 1 second line, and this session 1 + its warning + 3 detail lines = 13, too many; without second lines, 12.
      for (const [bodyRows, hasSecond] of [[40, true], [16, false]] as const) {
        const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, scroll: { offset: 0, bodyRows } } })
        await ui.press({ key: `open:${groupKeyOf(recordOf())}` })
        const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
        // The first agent's second line is its permission detail, under a tree line.
        expect(texts.includes('   │   permission: Bash')).toBe(hasSecond)
        expect(texts.at(-1)).toBe('limits: no reading yet')
        await ui.press({ key: 'back' })
        await ui.unmount()
      }
    }
  })
})
