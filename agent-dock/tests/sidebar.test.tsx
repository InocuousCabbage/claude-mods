import { describe, expect, mock, test } from 'claude-code/testing'

import { groupKeyOf } from '../hooks/project'
import { detailLinesOf, lookOf, miniMeterOf } from '../hooks/view'
import { BAND, cmd, DIR, dockWorld, PANE, recordOf, REPO, SESSION } from './fixtures'

const T0 = 1_000_000
const SURFACES = ['terminal', 'desktop'] as const

const seed = () => ({
  [`${DIR}/hub.json`]: JSON.stringify(recordOf({ sessionId: 'hub', name: 'product-campaign', status: 'needs-you', detail: 'permission: Bash', statusSince: T0 - 6 * 60_000, context: { percent: 52, threshold: 50, handoff: 'due' }, updatedAt: T0 })),
  [`${DIR}/field.json`]: JSON.stringify(recordOf({ sessionId: 'field', name: 'field-preserve', status: 'your-turn', statusSince: T0 - 14 * 60_000, cwd: `${REPO}/Claude/workspaces/dedupe-tool`, project: { repo: 'storefront-repo', area: 'dedupe-tool' }, updatedAt: T0 })),
  [`${DIR}/pipe.json`]: JSON.stringify(recordOf({ sessionId: 'pipe', name: 'pipeline-debug', status: 'stuck', statusSince: T0 - 11 * 60_000, cwd: 'C:/Users/X/etl-work', workingCopy: null, mainCopy: null, project: { repo: 'etl-work', area: null }, updatedAt: T0 })),
  [`${DIR}/gone.json`]: JSON.stringify(recordOf({ sessionId: 'gone', name: 'closed-one', updatedAt: T0 - 45_000 })),
})

describe('row looks', () => {
  test('colors, glyphs and the flag', () => {
    const row = { record: recordOf({ status: 'needs-you', context: { percent: 52, threshold: 50, handoff: 'due' }, statusSince: 0 }), isLive: true, isSelf: false }
    expect(lookOf(row, 6 * 60_000, 46)).toMatchObject({ glyph: '◐', glyphColor: 'warning', isBold: true, meterColor: 'error', flag: '⚑', time: ' 6m' })
    expect(lookOf({ ...row, isLive: false }, 0, 46)).toMatchObject({ glyph: '⊘', glyphColor: 'inactive', isDim: true })
    expect(lookOf({ ...row, isSelf: true }, 0, 46).name.startsWith('(you) ')).toBe(true)
    expect(miniMeterOf(25, 50)).toBe('▓▓▓░░')
  })

  test('a wide pane caps the name column at 24, so the (you) bar does not span it (F-NAME)', () => {
    const row = { record: recordOf({ name: 'a-session-name-much-longer-than-the-column' }), isLive: true, isSelf: false }
    expect(lookOf(row, 0, 200).name).toBe('a-session-name-much-lon…')
    expect(lookOf({ ...row, isSelf: true }, 0, 200).name).toBe('(you) a-session-name-much-lon…')
    expect(lookOf({ ...row, record: recordOf({ name: 'short' }) }, 0, 200).name).toBe('short'.padEnd(24))
    expect(lookOf(row, 0, 46).name).toHaveLength(46 - 32)
  })

  test('detail lines', () => {
    const lines = detailLinesOf(recordOf({ branch: 'agent/product', git: { ahead: 3, behind: 1, dirty: 4 }, detail: 'permission: Bash', lastAction: { text: 'Edit campaign.ts', at: 980_000 }, lastDoc: 'C:/r/handoffs/H.md', part: 2 }), 1_000_000)
    expect(lines).toEqual([
      'branch agent/product · ↑3 ↓1 · 4 changed',
      REPO,
      'permission: Bash · last: Edit campaign.ts 20s ago',
      'handoff: C:/r/handoffs/H.md (part 2)',
    ])
  })
})

describe('sparse records', () => {
  test('detailLinesOf does not throw when optional fields are missing', () => {
    const record = recordOf() as Record<string, unknown>
    delete record.lastAction
    delete record.git
    delete record.branch
    expect(detailLinesOf(record as never, 1_000_000).length).toBeGreaterThan(0)
  })
})

describe('sidebar', () => {
  test('the overview groups, orders and colors every session', async ($, on) => {
    dockWorld(on, { files: seed() })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    for (const surface of SURFACES) {
      for (const bodyColumns of [30, 46, 72]) {
        const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, bodyColumns } })
        const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
        const all = texts.join('\n')

        // 2 near handoff: product-campaign at 52% and this session at 42% (the world's default), both against 50.
        expect(texts[0]).toBe('Agent Dock  5 · 1 needs you · 1 stuck · 2 near handoff')
        // Names are cut to fit at 30 columns, so compare their first five letters.
        expect(all.indexOf('produ')).toBeLessThan(all.indexOf('sql-s'))
        expect(all).toContain('unresponsive')
        expect((await ui.findAll({ type: 'Button' })).map(b => b.props.label)).toEqual(['etl-work', 'storefront-repo / customer-workspace', 'storefront-repo / dedupe-tool'])
        expect((await ui.find({ type: 'Text', text: /^needs you$/ }))?.props).toMatchObject({ color: 'warning', bold: true })
        expect((await ui.find({ type: 'Text', text: /^stuck\?$/ }))?.props.color).toBe('error')
        expect((await ui.find({ type: 'Text', text: /^\(you\) / }))?.props.inverse).toBe(true)
        await ui.unmount()
      }
    }
  })

  test('a project opens to its details, and b goes back', async ($, on) => {
    dockWorld(on, { files: seed() })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    const key = groupKeyOf(recordOf())

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      await ui.press({ key: `open:${key}` })
      const opened = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
      expect(opened).toContain('storefront-repo / customer-workspace')
      expect(opened).toContain('branch agent/sql-schema · ↑3 ↓1 · 2 changed')
      expect(opened).not.toContain('pipeline-debug')
      expect((await ui.find({ type: 'Text', text: 'storefront-repo / customer-workspace' }))?.props.wrap).toBe('truncate-end')

      await ui.press({ key: 'back' })
      expect((await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')).toContain('pipeline-debug')
      await ui.unmount()
    }
  })

  test('the pane is accepted inline too', async ($, on) => {
    dockWorld(on, { files: seed() })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, props: { ...PANE.props, placement: 'inline', bodyColumns: 100 } })
      expect(await ui.find({ type: 'Text', text: /^Agent Dock/ })).toBeDefined()
      await ui.unmount()
    }
  })

  test('/dock-name renames this session; empty resets it', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('dock-name', 'product builder'))).text).toBe('This session shows in the dock as product builder.')
    await clock.advance(1)
    expect(world.record('me')?.name).toBe('product builder')

    expect((await $.command.run(cmd('dock-name', ''))).text).toBe('Dock name reset.')
    await clock.advance(1)
    expect(world.record('me')?.name).toBe('sql-schema')
  })

  test('/dock opens the pane', async ($, on) => {
    const world = dockWorld(on)
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect((await $.command.run(cmd('dock'))).text).toBe('Agent Dock opened.')
    expect(world.opened).toEqual(['agent-dock'])
  })
})

describe('opening the pane unasked: only where it will be a sidebar (F-DOCK, probe 3)', () => {
  const MAIN_SCREEN = { columns: 209, rows: 51, isFullscreen: false }

  test('nothing opens at start', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(4_000)
    expect(world.opened).toEqual([])
  })

  for (const surface of SURFACES) {
    test(`the first band drawn in the fullscreen layout opens it, once per load (${surface})`, async ($, on) => {
      const world = dockWorld(on)
      const clock = mock.clock(on, { now: T0 })
      await $.session.start(SESSION)

      const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface })
      await clock.advance(1)
      expect(world.opened).toEqual(['agent-dock'])

      await band.redraw()
      const pane = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      await clock.advance(4_000)
      expect(world.opened).toEqual(['agent-dock'])
      await pane.unmount()
      await band.unmount()
    })

    test(`a pane drawn in the fullscreen layout counts too (${surface})`, async ($, on) => {
      const world = dockWorld(on)
      const clock = mock.clock(on, { now: T0 })
      await $.session.start(SESSION)

      const pane = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      await clock.advance(1)
      expect(world.opened).toEqual(['agent-dock'])
      await pane.unmount()
    })

    test(`drawn outside the fullscreen layout, it does not open; /dock still does (${surface})`, async ($, on) => {
      const world = dockWorld(on)
      const clock = mock.clock(on, { now: T0 })
      await $.session.start(SESSION)

      const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface, viewport: MAIN_SCREEN })
      const pane = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface, viewport: MAIN_SCREEN, props: { ...PANE.props, placement: 'inline', bodyColumns: 205 } })
      await clock.advance(4_000)
      expect(world.opened).toEqual([])

      const typed = { ...cmd('dock'), presentation: { isFullscreen: false, columns: 209 } }
      expect((await $.command.run(typed)).text).toBe('Agent Dock opened.')
      expect(world.opened).toEqual(['agent-dock'])
      await pane.unmount()
      await band.unmount()
    })
  }
})
