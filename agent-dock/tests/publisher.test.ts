import { describe, expect, mock, test } from 'claude-code/testing'

import { aheadBehindOf, dirtyOf, mainCopyOf } from '../hooks/git'
import { isPlainFileName, removeArgv } from '../hooks/files'
import { denyReasonOf } from '../hooks/guard'
import { pathKey } from '../hooks/paths'
import { BAND, BOARD_WRITES, CWD, DIR, dockWorld, GIT, HOME, METER, OWNER_WRITES, recordOf, REPO, SESSION, turnDone } from './fixtures'

const T0 = 100_000
const SURFACES = ['terminal', 'desktop'] as const
/** A live session that joined this copy before this one (whose clock starts at T0). */
const OWNER = { [`${DIR}/owner.json`]: JSON.stringify(recordOf({ sessionId: 'owner', name: 'product-campaign', startedAt: 500, updatedAt: T0 })) }
const REASON = denyReasonOf('product-campaign')
/** What a tool call answered: a plugin's refusal comes back as `{ deny }`, a call that ran as `{ result, text }`. */
const said = (answer: { deny?: string; text?: string }): string | undefined => answer.deny ?? answer.text
/** A real call that tool.check answers `ask` for: its permission dialog may be up. */
const REAL_CALL = { tool: 'Bash', input: { command: 'npm ci' }, tool_use_id: 'toolu_1' }
/** The same call's tool.call, which ends once the dialog is answered and the tool has run. */
const CALL_ENDS = { tool: 'Bash', command: 'npm ci', tool_use_id: 'toolu_1' } as never

describe('git parsing', () => {
  test('main copy, ahead/behind, dirty', () => {
    expect(mainCopyOf('C:/r/.git\n', 'C:/r')).toBe('C:/r')
    expect(mainCopyOf('C:\\main\\.git', 'C:/wt/x')).toBe('C:/main')
    expect(mainCopyOf('C:/r/.git/modules/sub', 'C:/r/sub')).toBe('C:/r/sub')
    expect(aheadBehindOf('1\t3\n')).toEqual({ behind: 1, ahead: 3 })
    expect(aheadBehindOf('')).toEqual({ behind: 0, ahead: 0 })
    expect(dirtyOf(' M a.ts\n?? b.ts\n')).toBe(2)
    expect(dirtyOf('')).toBe(0)
  })

  test('delete commands', () => {
    expect(removeArgv('C:/Users/X/.claude/agent-dock/sessions/a.json')).toEqual(['cmd.exe', '/d', '/c', 'del', '/f', '/q', 'C:\\Users\\X\\.claude\\agent-dock\\sessions\\a.json'])
    expect(removeArgv('/home/x/.claude/agent-dock/sessions/a.json')).toEqual(['rm', '-f', '/home/x/.claude/agent-dock/sessions/a.json'])
  })

  test('only plain names are ever deleted (F-M6)', () => {
    expect(isPlainFileName('dd94f070-1c2b-4d3e-8f9a-0b1c2d3e4f5a.json')).toBe(true)
    expect(isPlainFileName('me-2.json')).toBe(true)
    for (const name of ['a&b.json', '100%.json', 'x^y.json', 'a b.json', '.json', 'a.json.txt', 'desktop.ini', '..\\a.json']) expect(isPlainFileName(name)).toBe(false)
  })
})

describe('publisher', () => {
  test('writes its record at start', async ($, on) => {
    const world = dockWorld(on)
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    const mine = world.record('me')
    expect(mine).toMatchObject({
      v: 1,
      sessionId: 'me',
      name: 'sql-schema',
      startedAt: T0,
      cwd: CWD,
      workingCopy: REPO,
      mainCopy: REPO,
      project: { repo: 'storefront-repo', area: 'customer-workspace' },
      branch: 'agent/sql-schema',
      status: 'your-turn',
      context: { percent: 42, threshold: 50, handoff: 'none' },
      git: { ahead: 3, behind: 1, dirty: 2 },
      share: false,
      continuedFrom: null,
      part: 1,
      updatedAt: T0,
    })
    // F-DOCK: nothing opens at start; the first render in the fullscreen layout opens the pane.
    expect(world.opened).toEqual([])
  })

  test('every git call takes no optional lock, so the model never meets the dock on .git/index.lock (F-I2)', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Bash', command: 'git add -A' } as never)
    await clock.advance(2_000)

    expect(world.gitCalls.filter(line => line.startsWith('git --no-optional-locks status ')).length).toBe(2)
    for (const line of world.gitCalls) expect(line).toMatch(/^git --no-optional-locks /)
  })

  test('statuses follow the session: working, needs you, stuck, your turn', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(1)
    expect(world.record('me')?.status).toBe('working')

    // A permission dialog: tool.check asks on a real call, and the band is not drawn for two samples (no band is mounted).
    world.checkDecision = 'ask'
    await $.tool.check(REAL_CALL)
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })

    world.failingTools.add('Bash')
    for (const n of [1, 2, 3]) await $.tool.call({ tool: 'Bash', command: `false ${n}` } as never)
    await clock.advance(1)
    expect(world.record('me')).toMatchObject({ status: 'stuck', detail: 'last 3 tool calls failed', lastAction: { text: 'Bash false' } })

    await $.turn.complete(turnDone('t1'))
    await clock.advance(1)
    expect(world.record('me')).toMatchObject({ status: 'your-turn', detail: null })
  })

  test('5 silent minutes in a turn is stuck', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(302_000)

    expect(world.record('me')).toMatchObject({ status: 'stuck', detail: 'no activity for 5m' })
  })

  test('a streamed step is activity: a turn that streams is not stuck', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(200_000)
    for await (const chunk of $.turn.step({ turnId: 't1', index: 1, model: 'claude', messageCount: 3 })) void chunk
    await clock.advance(200_000)

    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })

    await clock.advance(104_000)
    expect(world.record('me')).toMatchObject({ status: 'stuck', detail: 'no activity for 5m' })
  })

  test('a /clear moves the file to the new id, with continuedFrom, the same name and the original startedAt', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    world.sessionId = 'me-2'
    await $.session.end({ reason: 'clear', sessionId: 'me', resume: {} } as never)
    await clock.advance(2_000)

    expect(world.removed).toContain(`${DIR}/me.json`)
    expect(world.record('me')).toBe(null)
    expect(world.record('me-2')).toMatchObject({ continuedFrom: 'me', part: 2, name: 'sql-schema', startedAt: T0 })
    const written = world.log.indexOf(`write ${DIR}/me-2.json`)
    expect(written).toBeGreaterThanOrEqual(0)
    expect(written).toBeLessThan(world.log.indexOf(`remove ${DIR}/me.json`))
  })

  test('a /resume moves the row to the new id, as a /clear does', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    await $.session.end({ reason: 'resume', sessionId: 'me', resume: {} } as never)
    world.sessionId = 'me-2'
    await clock.advance(2_000)

    expect(world.record('me')).toBe(null)
    expect(world.record('me-2')).toMatchObject({ continuedFrom: 'me', part: 2, name: 'sql-schema', startedAt: T0 })
    expect(world.writes.some(write => write.path === `${DIR}/me.json` && (JSON.parse(write.text) as { ended?: true }).ended === true)).toBe(false)
    const written = world.log.indexOf(`write ${DIR}/me-2.json`)
    expect(written).toBeGreaterThanOrEqual(0)
    expect(written).toBeLessThan(world.log.indexOf(`remove ${DIR}/me.json`))
  })

  test('an ending session writes "ended": true (hidden at once), then deletes its file, and a later tick writes nothing', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.session.end({ reason: 'other', sessionId: 'me', resume: {} } as never)

    expect(world.removed).toContain(`${DIR}/me.json`)
    expect(world.record('me')).toBe(null)
    const last = world.writes.filter(write => write.path === `${DIR}/me.json`).at(-1)
    expect(JSON.parse(last?.text ?? '{}')).toMatchObject({ sessionId: 'me', ended: true })
    const lastWrite = world.log.lastIndexOf(`write ${DIR}/me.json`)
    expect(lastWrite).toBeGreaterThanOrEqual(0)
    expect(lastWrite).toBeLessThan(world.log.lastIndexOf(`remove ${DIR}/me.json`))

    const before = world.log.length
    await clock.advance(6_000)
    expect(world.log.length).toBe(before)
    expect(world.record('me')).toBe(null)
  })

  test('a reload keeps the chain: startedAt, part and continuedFrom come from its own file', async ($, on) => {
    const world = dockWorld(on, {
      files:{ [`${DIR}/me.json`]: JSON.stringify(recordOf({ sessionId: 'me', startedAt: 1_000, part: 2, continuedFrom: 'old', updatedAt: T0 - 1_000 })) },
    })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(world.record('me')).toMatchObject({ sessionId: 'me', startedAt: 1_000, part: 2, continuedFrom: 'old', updatedAt: T0 })
  })

  test('stale records are pruned; junk is skipped and kept (review focus 4)', async ($, on) => {
    const world = dockWorld(on, {
      files: {
        [`${DIR}/old.json`]: JSON.stringify(recordOf({ sessionId: 'old', updatedAt: T0 - 700_000 })),
        [`${DIR}/quiet.json`]: JSON.stringify(recordOf({ sessionId: 'quiet', updatedAt: T0 - 40_000 })),
        [`${DIR}/half.json`]: '{"v":1,"sessionId":"ha',
        [`${DIR}/future.json`]: JSON.stringify({ ...recordOf({ sessionId: 'future' }), v: 2 }),
        [`${DIR}/desktop.ini`]: '[.ShellClassInfo]',
      },
    })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(world.removed).toEqual([`${DIR}/old.json`])
    expect(world.files.has(`${DIR}/quiet.json`.toLowerCase())).toBe(true)
    expect(world.files.has(`${DIR}/half.json`.toLowerCase())).toBe(true)
    expect(world.files.has(`${DIR}/future.json`.toLowerCase())).toBe(true)
    expect(world.files.has(`${DIR}/desktop.ini`.toLowerCase())).toBe(true)
  })

  test('a past-due file whose name is not plain is skipped, never handed to cmd.exe (F-M6)', async ($, on) => {
    const world = dockWorld(on, {
      files: {
        [`${DIR}/a&b.json`]: JSON.stringify(recordOf({ sessionId: 'a&b', updatedAt: T0 - 700_000 })),
        [`${DIR}/old.json`]: JSON.stringify(recordOf({ sessionId: 'old', updatedAt: T0 - 700_000 })),
      },
    })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(world.removed).toEqual([`${DIR}/old.json`])
    expect(world.files.has(`${DIR}/a&b.json`.toLowerCase())).toBe(true)
  })

  test('a whole v1 file with a copy that is not a path is skipped and kept; the owner check still runs (F-M1)', async ($, on) => {
    const bad = { ...recordOf({ sessionId: 'bad', startedAt: 1, updatedAt: T0 }), workingCopy: 5 }
    const world = dockWorld(on, { files: { ...OWNER, [`${DIR}/bad.json`]: JSON.stringify(bad) } })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(2_000)

    expect(world.uiLogs).toEqual([])
    expect(world.files.has(`${DIR}/bad.json`.toLowerCase())).toBe(true)
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)
  })

  test('two quiet ticks change nothing drawn: the board is written once', { plugins: [BOARD_WRITES] }, async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(2_000)
    await clock.advance(2_000)

    expect(world.statuses.filter(text => text === 'board')).toHaveLength(1)

    await clock.advance(2_000)
    expect(world.record('me')?.updatedAt).toBe(T0 + 6_000)
    expect(world.statuses.filter(text => text === 'board')).toHaveLength(1)
  })

  test('no home folder: nothing is written and nothing breaks (review focus 4)', async ($, on) => {
    const world = dockWorld(on, { home: null })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(4_000)

    expect(world.files.size).toBe(0)
  })

  test('no repo: grouped by folder, no git facts (review focus 2)', async ($, on) => {
    const world = dockWorld(on, { git: null, cwd: `${HOME}/etl-work` })
    mock.clock(on, { now: T0 })
    await $.session.start({ ...SESSION, cwd: `${HOME}/etl-work` })

    expect(world.record('me')).toMatchObject({ workingCopy: null, mainCopy: null, branch: null, git: null, project: { repo: 'etl-work', area: null }, name: 'etl-work' })
  })

  test('the working copy is the real path of the git top-level', async ($, on) => {
    const LINK = `${HOME}/repo-link`
    const world = dockWorld(on, { git: { ...GIT, top: LINK, common: `${LINK}/.git` }, realPaths: { [LINK]: REPO } })
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    expect(world.record('me')).toMatchObject({ workingCopy: REPO, mainCopy: REPO, project: { repo: 'storefront-repo', area: 'customer-workspace' } })
  })

  test('a session that moves into a worktree is followed on the next tick', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)

    const WORKTREE = `${HOME}/worktrees/storefront-repo/sql-schema`
    world.cwd = WORKTREE
    world.git = { ...GIT, top: WORKTREE }
    await clock.advance(2_000)

    expect(world.record('me')).toMatchObject({ cwd: WORKTREE, workingCopy: WORKTREE, mainCopy: REPO })
  })

  test('a move to the root of a worktree of the same repo keeps the area, so the project stays one group (F-I3)', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.record('me')?.project).toEqual({ repo: 'storefront-repo', area: 'customer-workspace' })

    const WORKTREE = `${HOME}/worktrees/storefront-repo/sql-schema`
    world.cwd = WORKTREE
    world.git = { ...GIT, top: WORKTREE }
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ cwd: WORKTREE, workingCopy: WORKTREE, mainCopy: REPO, project: { repo: 'storefront-repo', area: 'customer-workspace' } })

    // A folder inside the worktree names its own area again.
    world.cwd = `${WORKTREE}/apps/billing`
    await clock.advance(2_000)
    expect(world.record('me')?.project).toEqual({ repo: 'storefront-repo', area: 'billing' })
  })

  test('a session that starts at a worktree root has no area to keep', async ($, on) => {
    const WORKTREE = `${HOME}/worktrees/storefront-repo/sql-schema`
    const world = dockWorld(on, { cwd: WORKTREE, git: { ...GIT, top: WORKTREE } })
    mock.clock(on, { now: T0 })
    await $.session.start({ ...SESSION, cwd: WORKTREE })

    expect(world.record('me')?.project).toEqual({ repo: 'storefront-repo', area: null })
  })

  test('after a /clear, which resets $.state (probe 8), the owner and the board are written again (F-LIVE1)', { plugins: [OWNER_WRITES, BOARD_WRITES] }, async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.statuses).toEqual(['owner=product-campaign', 'board'])

    world.statuses.length = 0
    world.sessionId = 'me-2'
    await $.session.end({ reason: 'clear', sessionId: 'me', resume: {} } as never)
    await clock.advance(2_000)

    expect(world.statuses).toEqual(['owner=product-campaign', 'board'])
  })

  test("context-meter's figures and phase reach the record", { plugins: [METER] }, async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(2_000)

    expect(world.record('me')).toMatchObject({ context: { percent: 61, threshold: 60, handoff: 'writing' }, lastDoc: 'C:/r/handoffs/H.md' })
  })

  test('the first prompt names a session on main', async ($, on) => {
    const world = dockWorld(on, { git: { top: REPO, common: `${REPO}/.git`, branch: 'main', porcelain: '', counts: '0\t0\n' } })
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'Build the Product campaign capability end to end', origin: { kind: 'composer' } } as never)
    await clock.advance(5_000)

    expect(world.record('me')?.name).toBe('build-the-product-campaign')
  })
})

describe('permission dialogs: tool.check asks on a real call, and the band is not drawn while the dialog is up (probe 6)', () => {
  for (const surface of SURFACES) {
    test(`while the band keeps drawing (auto mode, or no dialog), it never needs you (${surface})`, async ($, on) => {
      const world = dockWorld(on)
      const clock = mock.clock(on, { now: T0 })
      await $.session.start(SESSION)
      const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface })
      await $.turn.start({ text: 'go', turnId: 't1' })
      world.checkDecision = 'ask'
      await $.tool.check(REAL_CALL)

      for (let second = 1; second <= 10; second += 1) {
        await clock.advance(1_000)
        expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
      }
      await $.tool.call(CALL_ENDS)
      await band.unmount()
    })
  }

  test('with the band not drawn (a dialog is up), needs you after two samples', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    world.checkDecision = 'ask'
    await $.tool.check(REAL_CALL)

    await clock.advance(1_600)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
    await clock.advance(1_000)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })
  })

  for (const surface of SURFACES) {
    test(`the band drawing again (the dialog was answered, the tool runs) is working again (${surface})`, async ($, on) => {
      const world = dockWorld(on)
      const clock = mock.clock(on, { now: T0 })
      await $.session.start(SESSION)
      await $.turn.start({ text: 'go', turnId: 't1' })
      world.checkDecision = 'ask'
      await $.tool.check(REAL_CALL)
      await clock.advance(2_600)
      expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })

      const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface })
      await clock.advance(1_000)
      expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
      await $.tool.call(CALL_ENDS)
      await band.unmount()
    })
  }

  test("the call's end forgets it: no needs-you after it, however long the band stays away", async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    world.checkDecision = 'ask'
    await $.tool.check(REAL_CALL)
    await clock.advance(500)
    await $.tool.call(CALL_ENDS)

    await clock.advance(10_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
  })

  test("needs you clears when the call ends, and stays cleared", async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    world.checkDecision = 'ask'
    await $.tool.check(REAL_CALL)
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })

    await $.tool.call(CALL_ENDS)
    await clock.advance(10_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
  })

  test('an allow on a real call opens nothing', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'allow'
    await $.tool.check(REAL_CALL)
    await clock.advance(3_000)

    expect(world.record('me')).toMatchObject({ status: 'your-turn', detail: null })
  })

  test('an ask on a query (no tool_use_id) opens nothing', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    await $.tool.check({ tool: 'Bash', input: { command: 'npm ci' } })
    await clock.advance(3_000)

    expect(world.record('me')).toMatchObject({ status: 'your-turn', detail: null })
  })

  test('an AskUserQuestion ask keeps the question its own: no permission detail', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    await $.tool.check({ tool: 'AskUserQuestion', input: { questions: [] }, tool_use_id: 'toolu_2' })
    await clock.advance(3_000)

    expect(world.record('me')).toMatchObject({ status: 'your-turn', detail: null })
  })
})

describe('publish failures', () => {
  test('a refused write goes to the debug log once, nothing throws, and publishing resumes once writes work', async ($, on) => {
    const world = dockWorld(on, { files: OWNER })
    world.deniedWrites.add(pathKey(`${DIR}/me.json`))
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.uiLogs).toHaveLength(1)
    // The owner check runs though this session's own write failed (F-M3): the guard still blocks.
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)

    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(6_000)

    expect(world.record('me')).toBe(null)
    expect(world.uiLogs).toHaveLength(1)
    expect(world.uiLogs[0]).toMatchObject({ to: 'debug', text: expect.stringMatching(/publish failed: .*EACCES/) })
    expect(said(await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never))).toBe(REASON)

    world.deniedWrites.clear()
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ status: 'working' })
    expect(world.uiLogs).toHaveLength(1)
  })

  test('a refused write from a status change is logged', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.deniedWrites.add(pathKey(`${DIR}/me.json`))
    await $.turn.start({ text: 'go', turnId: 't1' })
    await clock.advance(1)

    expect(world.uiLogs).toMatchObject([{ to: 'debug', text: expect.stringMatching(/publish failed: .*EACCES/) }])
  })

  test('a refused write on a tick is logged', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.deniedWrites.add(pathKey(`${DIR}/me.json`))
    await clock.advance(6_000)

    expect(world.uiLogs).toMatchObject([{ to: 'debug', text: expect.stringMatching(/publish failed: .*EACCES/) }])
  })
})
