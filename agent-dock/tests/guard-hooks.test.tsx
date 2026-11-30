import { describe, expect, mock, test } from 'claude-code/testing'

import { denyReasonOf } from '../hooks/guard'
import { pathKey } from '../hooks/paths'
import { BAND, cmd, DIR, dockWorld, HOME, PANE, recordOf, REPO, SESSION } from './fixtures'

const T0 = 100_000
/** The owner: a live session in the same copy that joined before this one (whose clock starts at T0). */
const ownerAt = (updatedAt: number) => JSON.stringify(recordOf({ sessionId: 'owner', name: 'product-campaign', startedAt: 500, updatedAt }))
const OWNER = { [`${DIR}/owner.json`]: ownerAt(T0) }
const REASON = denyReasonOf('product-campaign')
/** What a tool call answered: a plugin's refusal comes back as `{ deny }`, a call that ran as `{ result, text }`. */
const said = (answer: { deny?: string; text?: string }): string | undefined => answer.deny ?? answer.text
const QUEUED = 'Moving this session to its own worktree: the prompt is queued.'

describe('the guard', () => {
  test('a second session cannot edit or commit in the shared copy, but can read', async ($, on) => {
    dockWorld(on, { files: OWNER })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    const edit = await $.tool.call({ tool: 'Edit', file_path: `${REPO}/apps/customer-workspace/a.ts`, old_string: 'a', new_string: 'b' } as never)
    expect(said(edit)).toBe(REASON)

    const commit = await $.tool.call({ tool: 'Bash', command: 'cd apps && git add -A && git commit -m wip' } as never)
    expect(said(commit)).toBe(REASON)

    expect(said(await $.tool.call({ tool: 'Bash', command: 'git status' } as never))).toBe('ok')
    expect(said(await $.tool.call({ tool: 'Edit', file_path: `${HOME}/.claude/notes.md`, old_string: 'a', new_string: 'b' } as never))).toBe('ok')
  })

  test('the first session is never blocked', async ($, on) => {
    dockWorld(on, { files: { [`${DIR}/later.json`]: JSON.stringify(recordOf({ sessionId: 'later', startedAt: T0 + 5_000, updatedAt: T0 })) } })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')
  })

  test('a resumed session that joins a copy in use is second, however long ago it first launched (F-I1)', async ($, on) => {
    // usage().startedAt answers a resumed session's FIRST launch: here before the owner's.
    const world = dockWorld(on, { files: OWNER, startedAt: 100 })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(world.record('me')?.startedAt).toBe(T0)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)
  })

  test('the band warns and w queues the worktree prompt once, on every surface (#25: one move at a time)', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    const presses = []
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface })
      expect((await ui.find({ type: 'Text', text: /^⚠ / }))?.text).toBe('⚠ product-campaign is already working in this copy.')
      presses.push(await ui.press({ key: 'worktree' }))
      await ui.unmount()
    }

    await clock.advance(1)
    await clock.settle()
    // A Button's press carries no answer: the second press is refused silently and submits nothing.
    expect(presses[1]).toEqual({ element: 'worktree' })
    expect(world.submitted).toHaveLength(1)
    expect(world.submitted[0]).toContain('Run /superpowers:using-git-worktrees')
    expect(world.submitted[0]).toContain('C:\\Users\\X\\worktrees\\storefront-repo\\sql-schema')
    expect(world.statuses).toEqual([])

    for (const surface of ['terminal', 'desktop'] as const) {
      const pane = await $.ui.mount({ ...PANE, plugin: 'agent-dock', surface })
      const warning = await pane.find({ type: 'Text', text: /^⚠ / })
      expect(warning?.text).toBe('⚠ product-campaign owns this copy: w on the band, or /worktree')
      // At 46 columns it would wrap, a row the pane's fit never counted (spec 5.4).
      expect(warning?.props.wrap).toBe('truncate-end')
      await pane.unmount()
    }
  })

  test('/worktree queues the same prompt', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)
    await clock.advance(1)
    await clock.settle()
    expect(world.submitted[0]).toContain('agent/sql-schema')
  })

  test('a second /worktree while a move is queued says so and queues nothing (#25)', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)
    expect((await $.command.run(cmd('worktree'))).text).toBe('A worktree move is already queued.')
    await clock.advance(1)
    await clock.settle()
    expect((await $.command.run(cmd('worktree'))).text).toBe('A worktree move is already queued.')
    await clock.advance(1)
    await clock.settle()
    expect(world.submitted).toHaveLength(1)
  })

  test('a queued move is forgotten after 2 minutes, so w works again (#25)', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)

    for (let step = 1; step <= 6; step += 1) {
      world.put(`${DIR}/owner.json`, ownerAt(T0 + step * 20_000))
      if (step === 5) expect((await $.command.run(cmd('worktree'))).text).toBe('A worktree move is already queued.')
      await clock.advance(20_000)
    }

    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe(REASON)
    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)
    await clock.advance(1)
    await clock.settle()
    expect(world.submitted).toHaveLength(2)
  })

  test('a queued move is forgotten once the block lifts (#25)', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)

    await clock.advance(32_000)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe('ok')

    world.put(`${DIR}/owner.json`, ownerAt(T0 + 34_000))
    await clock.advance(2_000)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe(REASON)
    expect((await $.command.run(cmd('worktree'))).text).toBe(QUEUED)
  })

  test('/dock-share lets it write; /dock-share off blocks it again', async ($, on) => {
    dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect((await $.command.run(cmd('dock-share'))).text).toBe('This session may now write in the shared copy.')
    await clock.advance(1)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')

    expect((await $.command.run(cmd('dock-share', 'off'))).text).toBe('This session is held to its own worktree again.')
    await clock.advance(1)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)
  })

  test('/dock-share takes on, off or nothing: anything else answers with the usage and changes nothing (#24)', async ($, on) => {
    dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    for (const typo of ['of', 'no', 'false', 'onn']) {
      expect((await $.command.run(cmd('dock-share', typo))).text).toBe('Usage: /dock-share [on|off]')
      await clock.advance(1)
      expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)
    }

    expect((await $.command.run(cmd('dock-share', 'on'))).text).toBe('This session may now write in the shared copy.')
    await clock.advance(1)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')

    expect((await $.command.run(cmd('dock-share', 'of'))).text).toBe('Usage: /dock-share [on|off]')
    await clock.advance(1)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')
  })

  test('the block lifts when the owner goes quiet', async ($, on) => {
    dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe(REASON)

    await clock.advance(32_000)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe('ok')
  })

  test('a git refresh that fails for a moment keeps the last good facts, and the block (F-M2)', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe(REASON)

    const callsBefore = world.gitCalls.length
    world.git = null
    world.put(`${DIR}/owner.json`, ownerAt(T0 + 30_000))
    await clock.advance(30_000)

    expect(world.gitCalls.length).toBeGreaterThan(callsBefore)
    expect(world.record('me')).toMatchObject({ workingCopy: REPO, mainCopy: REPO })
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe(REASON)

    // A new folder git cannot read is no repo: there the facts do drop.
    world.cwd = `${HOME}/etl-work`
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ cwd: `${HOME}/etl-work`, workingCopy: null, mainCopy: null })
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git push' } as never))).toBe('ok')
  })

  test('a session outside any repo is never blocked (review focus 2)', async ($, on) => {
    dockWorld(on, { files: OWNER, git: null })
    mock.clock(on, { now: T0 })
    await $.session.start({ ...SESSION, cwd: `${HOME}/etl-work` })
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git add -A' } as never))).toBe('ok')
  })

  test('still first in its copy after a /clear (the session keeps its place)', async ($, on) => {
    // `other` joined after this session (T0), and before the new id is seen (the tick at T0 + 2 s).
    const other = (updatedAt: number) => JSON.stringify(recordOf({ sessionId: 'other', startedAt: T0 + 1_000, updatedAt }))
    const world = dockWorld(on, { files: { [`${DIR}/other.json`]: other(T0) } })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')

    world.sessionId = 'me2'
    world.put(`${DIR}/other.json`, other(T0 + 3_000))
    await $.session.end({ sessionId: 'me', reason: 'clear' } as never)
    await clock.advance(3_000)
    await clock.settle()

    expect(world.record('me2')?.startedAt).toBe(T0)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')
  })

  test("never blocked by its own earlier id, when a /clear's old file could not be removed (F-M4)", async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    world.undeletable.add(pathKey(`${DIR}/me.json`))
    world.sessionId = 'me2'
    await $.session.end({ sessionId: 'me', reason: 'clear' } as never)
    await clock.advance(2_000)

    expect(world.record('me')).not.toBe(null)
    expect(world.record('me2')).toMatchObject({ continuedFrom: 'me', startedAt: T0 })
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe('ok')
  })
})
