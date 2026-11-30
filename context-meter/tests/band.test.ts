import { describe, expect, mock, test } from 'claude-code/testing'

import { BAND, meterWorld, SESSION, turnDone } from './fixtures'

const SURFACES = ['terminal', 'desktop'] as const

describe('band', () => {
  const cases = [
    [39, 'subtle', false],
    [40, 'warning', true],
    [50, 'error', true],
  ] as const

  for (const [percent, color, hasButton] of cases) {
    test(`${percent}% of a 50% threshold is ${color}${hasButton ? ', with the handoff button' : ', with no button'}`, async ($, on) => {
      meterWorld(on, { percent })
      mock.clock(on)
      await $.session.start(SESSION)

      for (const surface of SURFACES) {
        const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
        const line = await ui.find({ type: 'Text', text: /^ctx / })

        expect(line?.text).toContain(`${percent}% / 50%`)
        expect(line?.props.color).toBe(color)
        expect((await ui.find({ type: 'Button', key: 'handoff' })) !== undefined).toBe(hasButton)
        await ui.unmount()
      }
    })
  }

  test('the threshold option moves the zones', { options: { threshold: 60 } }, async ($, on) => {
    meterWorld(on, { percent: 50 })
    mock.clock(on)
    await $.session.start(SESSION)

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      const line = await ui.find({ type: 'Text', text: /^ctx / })

      expect(line?.text).toContain('50% / 60%  · handoff soon')
      expect(line?.props.color).toBe('warning')
      await ui.unmount()
    }
  })

  test('the meter refreshes every 5 s while a turn runs, and at its end', async ($, on) => {
    const world = meterWorld(on, { percent: 10 })
    const clock = mock.clock(on)
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })

    world.percent = 33
    await clock.advance(5_000)
    const uis = []
    for (const surface of SURFACES) uis.push(await $.ui.mount({ ...BAND, plugin: 'context-meter', surface }))
    for (const ui of uis) expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('33% / 50%')

    world.percent = 47
    await $.turn.complete(turnDone('t1'))
    for (const ui of uis) expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('47% / 50%')
    for (const ui of uis) await ui.unmount()
  })

  test('the band yields to a survey', async ($, on) => {
    meterWorld(on, { percent: 60 })
    mock.clock(on)
    await $.session.start(SESSION)

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface, props: { ...BAND.props, hasSurvey: true } })

      expect(await ui.find({ type: 'Text', text: /^ctx / })).toBeUndefined()
      await ui.unmount()
    }
  })
})
