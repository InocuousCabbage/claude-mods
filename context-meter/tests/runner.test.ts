import { describe, expect, mock, test } from 'claude-code/testing'

import { BAND, cmd, CWD, LEFT_EXCHANGES, LEFT_QUEUED, LEFT_WRITING, meterWorld, REPO, SESSION, STATE_WRITES, turnDone } from './fixtures'

const NOON = Date.UTC(2026, 9, 7, 15)
const DOC = `${CWD}/handoffs/HANDOFF-2026-10-07-build-band.md`
const SURFACES = ['terminal', 'desktop'] as const
const FILES = {
  [`${REPO}/CLAUDE.md`]: '# repo rules',
  [`${CWD}/CONTEXT.md`]: 'app context',
  [`${CWD}/ARCHITECTURE-v2.md`]: 'arch',
}

describe('handoff', () => {
  test('from idle: writes the doc, clears, and submits the resume prompt', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('handoff'))).text).toBe('Handoff started.')
    await clock.advance(1)

    expect(world.writes).toEqual([DOC])
    expect(world.files.get(DOC.toLowerCase())?.text).toBe('# Handoff\n')
    expect(world.commands).toEqual(['clear'])
    expect(world.forkPrompts[0]).toContain('# repo rules')
    expect(world.forkPrompts[0]).toContain('app context')
    expect(world.submitted).toHaveLength(1)
    expect(world.submitted[0]).toContain(`Continue the work from the handoff at ${DOC}.`)
    expect(world.submitted[0]).toContain(`- ${CWD}/CONTEXT.md`)
    expect(world.submitted[0]).toContain(`- ${CWD}/ARCHITECTURE-v2.md`)
    expect(world.submitted[0]).not.toContain('CLAUDE.md')

    const uis = []
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain(`continued from ${DOC}`)
      uis.push(ui)
    }

    await $.turn.start({ text: '', turnId: 'resume' })
    await $.turn.complete(turnDone('resume'))
    for (const ui of uis) {
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).not.toContain('continued from')
      await ui.unmount()
    }
  })

  test('during a turn: queued, then run when the turn ends', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'work', turnId: 't1' })

    expect((await $.command.run(cmd('handoff'))).text).toBe('Handoff queued: it starts when this turn ends.')
    await clock.advance(10)
    expect(world.writes).toEqual([])

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('handoff queued')
      await ui.unmount()
    }

    await $.turn.complete(turnDone('t1'))
    await clock.advance(1)
    expect(world.writes).toEqual([DOC])
    expect(world.commands).toEqual(['clear'])
  })

  for (const surface of SURFACES) {
    test(`the band button starts it on ${surface}`, async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: FILES })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)

      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      await ui.press({ key: 'handoff' })
      await clock.advance(1)

      expect(world.writes).toEqual([DOC])
    })
  }

  test('a fork that does not answer stops before the clear and offers a retry', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, fork: { isAnswered: false, reason: 'api-error' } })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([])
    expect(world.commands).toEqual([])
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('handoff failed: api-error')
      expect(await ui.find({ type: 'Button', key: 'retry' })).toBeDefined()
      await ui.unmount()
    }

    world.fork = { isAnswered: true, text: JSON.stringify({ topic: 'build band', markdown: '# Handoff\n' }) }
    const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface: 'terminal' })
    await ui.press({ key: 'retry' })
    await clock.advance(1)
    expect(world.writes).toEqual([DOC])
  })

  test('a resumed session with nothing to fork says to send a message, then retry', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, fork: { isAnswered: false, reason: 'nothing-to-fork' } })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([])
    expect(world.commands).toEqual([])
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain(
        'handoff failed: resumed session has no reply yet; send any message, then r',
      )
      expect(await ui.find({ type: 'Button', key: 'retry' })).toBeDefined()
      await ui.unmount()
    }
  })

  test('a reply that is not the JSON asked for fails as a bad reply', async ($, on) => {
    const world = meterWorld(on, { percent: 55, fork: { isAnswered: true, text: 'Sorry, I cannot do that.' } })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([])
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('handoff failed: bad reply')
      await ui.unmount()
    }
  })

  test('a path outside the repo falls back to the default path', async ($, on) => {
    const world = meterWorld(on, { files: FILES, fork: { isAnswered: true, text: JSON.stringify({ path: 'C:/Windows/evil.md', topic: 'build band', markdown: '# H\n' }) } })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([DOC])
  })

  test('a path through a link that leads outside the repo falls back to the default path', async ($, on) => {
    const world = meterWorld(on, {
      files: FILES,
      realPaths: { [`${REPO}/docs`]: 'C:/Elsewhere/docs' },
      fork: { isAnswered: true, text: JSON.stringify({ path: `${REPO}/docs/linked/h.md`, topic: 'build band', markdown: '# H\n' }) },
    })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([DOC])
  })

  test('a taken doc path gets -2', async ($, on) => {
    const world = meterWorld(on, { files: { ...FILES, [DOC]: 'older handoff' } })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([DOC.replace(/\.md$/, '-2.md')])
    expect(world.files.get(DOC.toLowerCase())?.text).toBe('older handoff')
  })

  test('a rule in CONTEXT.md reaches the fork, and the path it chose is used', async ($, on) => {
    const ruled = `${REPO}/docs/handoffs/2026-10-07-build-band.md`
    const world = meterWorld(on, {
      files: { ...FILES, [`${CWD}/CONTEXT.md`]: 'Save handoff docs in docs/handoffs/ named YYYY-MM-DD-<topic>.md.' },
      fork: { isAnswered: true, text: JSON.stringify({ path: ruled, topic: 'build band', markdown: '# H\n' }) },
    })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.forkPrompts[0]).toContain('Save handoff docs in docs/handoffs/ named YYYY-MM-DD-<topic>.md.')
    expect(world.writes).toEqual([ruled])
  })

  test('a refused clear keeps the doc and says where it is', async ($, on) => {
    const world = meterWorld(on, { files: FILES, clearFails: true })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.writes).toEqual([DOC])
    expect(world.submitted).toEqual([])
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain(`handoff failed: clear refused; doc saved at ${DOC}`)
      await ui.unmount()
    }
  })

  test('a second trigger while one runs does nothing (review focus 1)', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('handoff'))).text).toBe('Handoff started.')
    expect((await $.command.run(cmd('handoff'))).text).toBe('A handoff is already under way.')
    await clock.advance(1)

    expect(world.writes).toEqual([DOC])
    expect(world.commands).toEqual(['clear'])
    expect(world.submitted).toHaveLength(1)
  })

  test('no repo and no context files (review focus 2)', async ($, on) => {
    const home = 'C:/Users/X'
    const world = meterWorld(on, { cwd: home, gitTop: null })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start({ ...SESSION, cwd: home })
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const doc = `${home}/handoffs/HANDOFF-2026-10-07-build-band.md`
    expect(world.writes).toEqual([doc])
    expect(world.forkPrompts[0]).toContain('No CLAUDE.md or CONTEXT.md files were found.')
    expect(world.submitted[0]).toContain('First read it.\n')
  })
})

describe('the last exchanges go in the doc word for word', () => {
  const STEPS = '## 2. Creating the webhook\n1. In Teams, open **⋯ → Workflows**.\n2. Set "Who can trigger" to `Anyone`.\n\nOK to push two branches?'

  test("a handoff queued during a turn carries that turn's reply, the one the clear would hide", async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    for (const [turnId, text, answer] of [['t1', 'first ask', 'first reply'], ['t2', 'I merged 88.', 'Pulled it.']] as const) {
      await $.turn.start({ text, turnId })
      await $.turn.complete(turnDone(turnId, answer))
    }
    await $.turn.start({ text: 'how do I create the webhook?', turnId: 't3' })
    await $.command.run(cmd('handoff'))
    await $.turn.complete(turnDone('t3', STEPS))
    await clock.advance(1)

    const doc = world.files.get(DOC.toLowerCase())?.text ?? ''
    expect(doc).toStartWith('# Handoff\n\n## Last exchanges, word for word\n')
    expect(doc).toContain('```\nI merged 88.\n```')
    expect(doc).toContain('```markdown\nPulled it.\n```')
    expect(doc).toContain('```\nhow do I create the webhook?\n```')
    expect(doc).toContain('```markdown\n' + STEPS + '\n```')
    expect(doc).not.toContain('first ask')
    expect(world.forkPrompts[0]).toContain('context-meter adds the last exchanges with the person word for word after your document')
    expect(world.submitted[0]).toContain('Its last section holds our last exchanges word for word.')
    expect(world.commands).toEqual(['clear'])
  })

  test("with no turn yet, the doc is the fork's alone and the resume prompt is the plain one", async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.files.get(DOC.toLowerCase())?.text).toBe('# Handoff\n')
    expect(world.forkPrompts[0]).not.toContain('context-meter adds the last exchanges')
    expect(world.submitted[0]).not.toContain('word for word')
  })

  test("the handoff's own clear starts them over: the next handoff holds the resume turn, not the turns before", async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'the cleared ask', turnId: 't1' })
    await $.turn.complete(turnDone('t1', 'old reply'))
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    await $.turn.start({ text: world.submitted[0] ?? '', turnId: 'resume' })
    await $.turn.complete(turnDone('resume', 'Status: three lines.'))
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const second = world.files.get(DOC.replace(/\.md$/, '-2.md').toLowerCase())?.text ?? ''
    expect(second).toContain('Status: three lines.')
    expect(second).not.toContain('the cleared ask')
  })

  for (const reason of ['clear', 'resume'] as const) {
    test(`a ${reason} typed by hand starts them over`, async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: FILES })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.turn.start({ text: 'from the old session', turnId: 't1' })
      await $.turn.complete(turnDone('t1', 'old reply'))
      await $.session.end({ sessionId: 'before', reason, resume: {} } as never)
      await $.turn.start({ text: 'from the new session', turnId: 't2' })
      await $.turn.complete(turnDone('t2', 'new reply'))
      await $.command.run(cmd('handoff'))
      await clock.advance(1)

      const doc = world.files.get(DOC.toLowerCase())?.text ?? ''
      expect(doc).toContain('from the new session')
      expect(doc).not.toContain('from the old session')
    })
  }

  test("a subagent's turn is not an exchange", async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'ask', turnId: 't1' })
    await $.turn.complete({ ...(turnDone('sub', 'the subagent report') as object), agentId: 'a1' } as never)
    await $.turn.complete(turnDone('t1', 'main reply'))
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const doc = world.files.get(DOC.toLowerCase())?.text ?? ''
    expect(doc).toContain('```markdown\nmain reply\n```')
    expect(doc).not.toContain('the subagent report')
  })

  test('each exchange is kept in $.state as it ends', { plugins: [STATE_WRITES] }, async ($, on) => {
    const world = meterWorld(on, { percent: 55 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'q1', turnId: 't1' })
    await $.turn.complete(turnDone('t1', 'a1'))

    expect(world.log).toContain('state exchanges=[{"prompt":"q1","reply":"a1"}]')
  })

  test('a reload keeps them: they are read back from $.state', { plugins: [LEFT_EXCHANGES] }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.files.get(DOC.toLowerCase())?.text).toContain('```\nkept before the reload\n```')
  })
})

describe('a turn during the write (F-I4)', () => {
  test('a turn that starts before the fork answers: the doc is kept, nothing is cleared, and r is offered', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    const release = world.holdFork()

    expect((await $.command.run(cmd('handoff'))).text).toBe('Handoff started.')
    await clock.advance(1)
    await $.turn.start({ text: 'a background agent finished', turnId: 't2' })
    release()
    await clock.settle()

    expect(world.writes).toEqual([DOC])
    expect(world.commands).toEqual([])
    expect(world.submitted).toEqual([])
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
      expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain(`handoff failed: a turn ran while writing; doc saved at ${DOC}`)
      expect(await ui.find({ type: 'Button', key: 'retry' })).toBeDefined()
      await ui.unmount()
    }

    await $.turn.complete(turnDone('t2'))
    const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface: 'terminal' })
    await ui.press({ key: 'retry' })
    await clock.advance(1)
    expect(world.writes).toEqual([DOC, DOC.replace(/\.md$/, '-2.md')])
    expect(world.commands).toEqual(['clear'])
  })

  test('a turn while the handoff only waits in the queue changes nothing', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'work', turnId: 't1' })
    await $.command.run(cmd('handoff'))
    await $.turn.complete(turnDone('t1'))
    await clock.advance(1)

    expect(world.commands).toEqual(['clear'])
  })
})

describe('a reload during a handoff (F-M8)', () => {
  for (const [plugin, phase] of [[LEFT_WRITING, 'writing'], [LEFT_QUEUED, 'queued']] as const) {
    test(`a ${phase} phase left by an earlier load fails as interrupted, and r runs it again`, { plugins: [plugin] }, async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: FILES })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)

      for (const surface of SURFACES) {
        const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface })
        expect((await ui.find({ type: 'Text', text: /^ctx / }))?.text).toContain('handoff failed: interrupted by a reload')
        expect(await ui.find({ type: 'Button', key: 'retry' })).toBeDefined()
        await ui.unmount()
      }

      const ui = await $.ui.mount({ ...BAND, plugin: 'context-meter', surface: 'terminal' })
      await ui.press({ key: 'retry' })
      await clock.advance(1)
      expect(world.writes).toEqual([DOC])
    })
  }
})

describe('/clear resets $.state (probe 8): the meter writes its values back (F-LIVE1)', () => {
  const VALUES = (phase: string, lastDoc: string) => [
    'state threshold=60',
    'state percent=55',
    `state phase=${JSON.stringify(phase)}`,
    'state reason=""',
    `state lastDoc=${JSON.stringify(lastDoc)}`,
  ]

  for (const reason of ['clear', 'resume'] as const) {
    test(`after a ${reason} typed by hand, every value is written again from the module`, { options: { threshold: 60 }, plugins: [STATE_WRITES] }, async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: FILES })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1)
      world.log.length = 0

      await $.session.end({ sessionId: 'before', reason, resume: {} } as never)
      await clock.advance(1_000)

      expect(world.log).toEqual(expect.arrayContaining(VALUES('done', DOC)))
    })
  }

  test('an exit writes nothing back', { plugins: [STATE_WRITES] }, async ($, on) => {
    const world = meterWorld(on, { percent: 55 })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    world.log.length = 0

    await $.session.end({ sessionId: 'before', reason: 'prompt_input_exit', resume: {} } as never)
    await clock.advance(1_000)

    expect(world.log).toEqual([])
  })

  test("the handoff's own clear: the values are written again before the resume prompt", { options: { threshold: 60 }, plugins: [STATE_WRITES] }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const cleared = world.log.indexOf('command clear')
    const submitted = world.log.indexOf('submit')
    expect(cleared).toBeGreaterThan(-1)
    const between = world.log.slice(cleared + 1, submitted)
    expect(between).toEqual(expect.arrayContaining(VALUES('writing', DOC)))
  })
})

describe('a handoff that may not cover the last turn (tracker #67)', () => {
  test('a fork that last saw an earlier prompt: the doc starts with the note', async ($, on) => {
    const fork = { isAnswered: true as const, text: JSON.stringify({ topic: 'build band', markdown: '# Handoff\n', lastPrompt: 'first ask' }) }
    const world = meterWorld(on, { percent: 55, files: FILES, fork })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'first ask', turnId: 't1' })
    await $.turn.complete(turnDone('t1', 'first reply'))
    await $.turn.start({ text: 'can we move onto the next plan yet?', turnId: 't2' })
    await $.turn.complete(turnDone('t2'))

    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const doc = world.files.get(DOC.toLowerCase())?.text ?? ''
    expect(doc).toStartWith('> **⚠ context-meter: this handoff may not cover the last turn.**')
    expect(doc).toContain('«can we move onto the next plan yet?»')
    expect(doc).toContain('session-1')
    expect(doc).toContain('# Handoff')
  })
})
