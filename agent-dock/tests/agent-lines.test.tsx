import { describe, expect, mock, test } from 'claude-code/testing'

import type { DockAgent } from '../types'
import type { ListedAgent } from '../hooks/agents'
import { groupKeyOf } from '../hooks/project'
import { agentDetailOf, agentLookOf, collapsedAgentsOf } from '../hooks/view'
import { agentOf, BOARD_WRITES, DIR, dockWorld, PANE, recordOf, SESSION } from './fixtures'

const T0 = 1_000_000
const SURFACES = ['terminal', 'desktop'] as const
const hub = (agents: DockAgent[], over = {}) => ({
  [`${DIR}/hub.json`]: JSON.stringify(recordOf({ sessionId: 'hub', name: 'product-campaign', status: 'needs-you', detail: 'permission: Bash (check indexes)', updatedAt: T0, agents, ...over })),
})
const TWO = [
  agentOf({ id: 'a1', description: 'find migrations', startedAt: T0 - 60_000, tools: 12, lastAction: { text: 'Grep migration', at: T0 - 2_000 } }),
  agentOf({ id: 'a2', description: 'check indexes', type: 'general-purpose', state: 'needs-you', detail: 'permission: Bash', startedAt: T0 - 5_000, tools: 1 }),
]

describe('agent line looks (spec 5.3)', () => {
  const now = 100_000
  const look = (over: Partial<DockAgent>) => agentLookOf(agentOf({ startedAt: now - 40_000, ...over }), now, 46, { isLast: false, isRowLive: true })

  test('glyph, color and middle column per state', () => {
    expect(look({ state: 'running' })).toMatchObject({ branch: '├', glyph: '●', glyphColor: 'success', isTime: true, middle: '40s'.padStart(9), isBold: false })
    expect(look({ state: 'needs-you' })).toMatchObject({ glyph: '◐', glyphColor: 'warning', isBold: true, isTime: false, middle: 'needs you' })
    expect(look({ state: 'stuck' })).toMatchObject({ glyph: '✖', glyphColor: 'error', middle: '   stuck?' })
    expect(look({ state: 'waiting' })).toMatchObject({ glyph: '◌', glyphColor: 'suggestion', isTime: true })
    expect(look({ state: 'idle' })).toMatchObject({ glyph: '○', glyphColor: 'suggestion', isTime: true })
    expect(look({ state: 'done' })).toMatchObject({ glyph: '✓', glyphColor: 'inactive', middle: '     done' })
    expect(look({ state: 'failed' })).toMatchObject({ glyph: '✖', glyphColor: 'error', middle: '   failed' })
    expect(look({ state: 'killed' })).toMatchObject({ glyph: '✖', glyphColor: 'error', middle: '   killed' })
    expect(look({ state: 'ended' })).toMatchObject({ glyph: '–', glyphColor: 'inactive', middle: '    ended' })
  })

  test('the time: seconds under a minute, then minutes; tool counts', () => {
    expect(look({ startedAt: now - 90_000 }).middle.trim()).toBe('1m')
    expect(look({ tools: 1 }).tools).toBe('1 tool'.padStart(9))
    expect(look({ tools: 12 }).tools).toBe('12 tools'.padStart(9))
  })

  test('the description fits the pane; the last line closes the tree; an unresponsive row dims its agents', () => {
    expect(look({ description: 'x'.repeat(40) }).description).toHaveLength(46 - 27)
    expect(agentLookOf(agentOf(), now, 46, { isLast: true, isRowLive: true }).branch).toBe('└')
    expect(agentLookOf(agentOf({ state: 'needs-you' }), now, 46, { isLast: false, isRowLive: false })).toMatchObject({ isDim: true, isBold: false })
  })

  test('the project view adds the type', () => {
    expect(agentLookOf(agentOf(), now, 72, { isLast: false, isRowLive: true, withType: true }).description.trimEnd()).toBe('find migrations  Explore')
  })

  test('collapsed: the most urgent glyph and the counts', () => {
    expect(collapsedAgentsOf([agentOf(), agentOf({ id: 'b', state: 'needs-you' }), agentOf({ id: 'c', state: 'done' })])).toEqual({ glyph: '◐', glyphColor: 'warning', text: '3 agents · 1 needs you' })
    expect(collapsedAgentsOf([agentOf(), agentOf({ id: 'b', state: 'stuck' })])).toEqual({ glyph: '✖', glyphColor: 'error', text: '2 agents · 1 stuck' })
    expect(collapsedAgentsOf([agentOf()])).toEqual({ glyph: '●', glyphColor: 'success', text: '1 agent' })
  })

  test("an agent's second line: its detail and its last action", () => {
    expect(agentDetailOf(agentOf({ detail: 'permission: Bash', lastAction: { text: 'Bash psql', at: now - 3_000 } }), now)).toBe('permission: Bash · last: Bash psql 3s ago')
    expect(agentDetailOf(agentOf({ lastAction: { text: 'Grep migration', at: now - 2_000 } }), now)).toBe('last: Grep migration 2s ago')
    expect(agentDetailOf(agentOf(), now)).toBe(null)
  })
})

describe('agent lines in the sidebar (spec 5.4)', () => {
  test('each agent draws under its session, the last one closing the tree, and the header counts them', async ($, on) => {
    dockWorld(on, { files: hub(TWO) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts[0]).toBe('Agent Dock  2 · 2 agents · 1 needs you · 1 near handoff')
      expect(texts).toContain('   ├ ')
      expect(texts).toContain('   └ ')
      expect(texts.some(text => text.startsWith(' find migrations'))).toBe(true)
      expect(texts).toContain('1m'.padStart(9))
      expect(texts).toContain(` ${'12 tools'.padStart(9)}`)
      const asking = (await ui.findAll({ type: 'Text', text: /^needs you$/ })).map(text => text.props)
      expect(asking.every(props => props.color === 'warning' && props.bold === true)).toBe(true)
      await ui.unmount()
    }
  })

  test("an unresponsive session's agent lines are dim", async ($, on) => {
    dockWorld(on, { files: hub(TWO, { updatedAt: T0 - 45_000 }) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      expect((await ui.find({ type: 'Text', text: /^ find migrations/ }))?.props.dimColor).toBe(true)
      await ui.unmount()
    }
  })

  test('an ended agent is drawn until 60 s after it ended, by this reader clock', async ($, on) => {
    dockWorld(on, { files: hub([agentOf({ id: 'gone', description: 'old task', state: 'done', endedAt: T0 - 61_000 }), agentOf({ id: 'fresh', description: 'new task', state: 'done', endedAt: T0 - 59_000 })]) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      const all = (await ui.findAll({ type: 'Text' })).map(text => text.text).join('\n')
      expect(all).toContain('new task')
      expect(all).not.toContain('old task')
      await ui.unmount()
    }
  })

  test('the project view adds the type and a second line', async ($, on) => {
    dockWorld(on, { files: hub(TWO) })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, bodyColumns: 72 } })
      await ui.press({ key: `open:${groupKeyOf(recordOf())}` })
      const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
      expect(texts.some(text => text.startsWith(' find migrations  Explore'))).toBe(true)
      expect(texts).toContain('   │   last: Grep migration 2s ago')
      expect(texts).toContain('       permission: Bash')
      // The view is shared state: go back, so the next surface starts from the overview.
      await ui.press({ key: 'back' })
      await ui.unmount()
    }
  })

  test("an agent's time going up rewrites the board, though nothing else changed", { plugins: [BOARD_WRITES] }, async ($, on) => {
    const world = dockWorld(on)
    const a1: ListedAgent = { id: 'a1', description: 'find migrations', type: 'Explore', status: 'running' }
    world.agents = [a1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    const before = world.statuses.filter(text => text === 'board').length
    await clock.advance(2_000)
    await clock.advance(2_000)
    expect(world.statuses.filter(text => text === 'board').length).toBe(before + 2)
  })
})
