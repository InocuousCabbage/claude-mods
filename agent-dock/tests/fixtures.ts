import type { On, RenderInput, SessionRateLimit, SessionStartInput } from 'claude-code'

import type { DockAgent, DockRecord, DockSpend } from '../types'
import type { ListedAgent } from '../hooks/agents'
import { baseOf, dirOf, isInside, normPath, pathKey } from '../hooks/paths'

export const HOME = 'C:/Users/X'
export const DIR = `${HOME}/.claude/agent-dock/sessions`
export const REPO = 'C:/Users/X/OneDrive - Contoso Company/storefront-repo'
export const CWD = `${REPO}/apps/customer-workspace`
export const SESSION: SessionStartInput = { surface: 'terminal', isInteractive: true, cwd: CWD }

export const PANE: RenderInput<'Pane'> = {
  component: 'Pane',
  surface: 'terminal',
  requestId: 'agent-dock',
  viewport: { columns: 180, rows: 48, isFullscreen: true },
  props: { title: 'Agent Dock', isFocused: false, bodyColumns: 46, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
}

export const BAND: RenderInput<'AbovePrompt'> = {
  component: 'AbovePrompt',
  surface: 'terminal',
  requestId: 'band',
  viewport: { columns: 180, rows: 48, isFullscreen: true },
  props: { hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 19 }, view: {} },
}

export const cmd = (command: string, args = '') => ({
  command,
  args,
  origin: { kind: 'composer' as const },
  presentation: { isFullscreen: true, columns: 180 },
})

export const turnDone = (turnId: string) => ({ answer: '', durationMs: 1, isAborted: false, turnId, reason: 'answer' }) as never

/** A whole record of another session, for seeding the status folder. */
export const recordOf = (over: Partial<DockRecord> = {}): DockRecord => ({
  v: 1,
  sessionId: 'other',
  continuedFrom: null,
  part: 1,
  name: 'product-campaign',
  startedAt: 500,
  cwd: CWD,
  workingCopy: REPO,
  mainCopy: REPO,
  project: { repo: 'storefront-repo', area: 'customer-workspace' },
  branch: 'main',
  status: 'working',
  statusSince: 500,
  detail: null,
  lastAction: null,
  context: { percent: 30, threshold: 50, handoff: 'none' },
  lastDoc: null,
  git: { ahead: 0, behind: 0, dirty: 0 },
  share: false,
  updatedAt: 0,
  ...over,
})

/** One agent entry as a status file carries it. */
export const agentOf = (over: Partial<DockAgent> = {}): DockAgent => ({
  id: 'a1',
  description: 'find migrations',
  type: 'Explore',
  state: 'running',
  startedAt: 0,
  endedAt: null,
  tools: 0,
  lastAction: null,
  detail: null,
  ...over,
})

export type GitAnswers = { top: string; common: string; branch: string; porcelain: string; counts: string | null }

export const GIT: GitAnswers = { top: REPO, common: `${REPO}/.git`, branch: 'agent/sql-schema', porcelain: ' M a.ts\n?? b.ts\n', counts: '1\t3\n' }

export type CheckDecision = 'allow' | 'ask' | 'deny'

/** The world beneath agent-dock, in memory. */
export type DockWorld = {
  files: Map<string, { path: string; text: string }>
  home: string | undefined
  /** The session's folder as `$.session.root()` answers it: it moves with a worktree move. */
  cwd: string
  sessionId: string
  /** What `$.session.usage().startedAt` answers: the first launch, long ago for a resumed session. The dock does not order by it. */
  startedAt: number
  percent: number
  /** What `$.agent.list()` answers: this session's agents. */
  agents: ListedAgent[]
  /** What `$.session.usage().cost.usd` answers; undefined leaves `cost` out. */
  cost: number | undefined
  /** What `$.session.usage().rateLimits` answers. */
  rateLimits: SessionRateLimit[]
  /** Set to make `$.agent.list()` fail. */
  isAgentListDown: boolean
  /** When set, a tool call stays running until it settles. */
  toolGate: Promise<void> | null
  git: GitAnswers | null
  checkDecision: CheckDecision
  failingTools: Set<string>
  removed: string[]
  /** Files whose removal fails (by pathKey), as a file another process holds open would. */
  undeletable: Set<string>
  /** Every git command line the dock ran, in order. */
  gitCalls: string[]
  /** Every file write and removal, in order: `write <path>` and `remove <path>`. */
  log: string[]
  /** Every file write with its text, in order. */
  writes: { path: string; text: string }[]
  registered: string[]
  submitted: string[]
  opened: string[]
  statuses: (string | undefined)[]
  /** Every `$.ui.log` line, with where it was sent. */
  uiLogs: { text: string; to: string }[]
  /** Files whose writes are refused (by pathKey), as a locked or read-only file would be. */
  deniedWrites: Set<string>
  /** Files whose reads are refused (by pathKey), as a locked one would be; empty by default. */
  deniedReads: Set<string>
  put: (path: string, text: string) => void
  record: (sessionId: string) => DockRecord | null
}

export function dockWorld(
  on: On,
  init: {
    files?: Record<string, string>
    home?: string | null
    cwd?: string
    sessionId?: string
    startedAt?: number
    git?: GitAnswers | null
    realPaths?: Record<string, string>
  } = {},
): DockWorld {
  const world: DockWorld = {
    files: new Map(),
    home: init.home === null ? undefined : (init.home ?? HOME),
    cwd: init.cwd ?? CWD,
    sessionId: init.sessionId ?? 'me',
    startedAt: init.startedAt ?? 1_000,
    percent: 42,
    agents: [],
    cost: undefined,
    rateLimits: [],
    isAgentListDown: false,
    toolGate: null,
    git: init.git === undefined ? { ...GIT } : init.git,
    checkDecision: 'allow',
    failingTools: new Set(),
    removed: [],
    undeletable: new Set(),
    gitCalls: [],
    log: [],
    writes: [],
    registered: [],
    submitted: [],
    opened: [],
    statuses: [],
    uiLogs: [],
    deniedWrites: new Set(),
    deniedReads: new Set(),
    put: (path, text) => {
      world.files.set(pathKey(path), { path: normPath(path), text })
    },
    record: sessionId => {
      const file = world.files.get(pathKey(`${DIR}/${sessionId}.json`))
      return file === undefined ? null : (JSON.parse(file.text) as DockRecord)
    },
  }
  for (const [path, text] of Object.entries(init.files ?? {})) world.put(path, text)

  const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
  const fail = () => ({ value: { exitCode: 128, stdout: '', stderr: 'fatal', isStdoutTruncated: false, isStderrTruncated: false } }) as never

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('turn.step', async function* ($, e) {
    yield { kind: 'text', index: 0, text: 'thinking aloud' } as never
    return { turnId: e.turnId, index: e.index, answer: 'thinking aloud', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  on('ui.render', () => ({ type: 'Text', props: {}, children: [''] }) as never)
  on('session.id', () => ({ value: world.sessionId }) as never)
  on('session.root', () => ({ value: world.cwd }) as never)
  on('session.usage', () =>
    ({
      value: {
        startedAt: world.startedAt,
        context: { window: 200_000, percent: world.percent },
        rateLimits: world.rateLimits,
        ...(world.cost === undefined ? {} : { cost: { usd: world.cost } }),
      },
    }) as never,
  )
  on('agent.list', () => (world.isAgentListDown ? { deny: 'agent list unavailable' } : { value: world.agents }) as never)
  on('env.get', ($, e) => ({ value: e.name === 'USERPROFILE' ? world.home : undefined }) as never)
  on('command.register', ($, e) => {
    world.registered.push(e.name)
    return { value: { command: e.name } } as never
  })
  on('command.run', () => ({ text: '' }))
  on('prompt.submit', ($, e) => {
    world.submitted.push(e.text)
    return { text: e.text }
  })
  on('ui.open', ($, e) => {
    world.opened.push(e.id)
    return { value: { isPlaced: true } } as never
  })
  on('ui.status', ($, e) => {
    world.statuses.push(e.text)
    return { value: undefined } as never
  })
  on('ui.log', ($, e) => {
    world.uiLogs.push({ text: e.text, to: e.to })
    return { value: undefined } as never
  })
  on('tool.check', () => ({ decision: world.checkDecision }) as never)
  on('tool.call', async ($, e) => {
    if (world.toolGate !== null) await world.toolGate
    return world.failingTools.has(e.tool) ? ({ isError: true, result: 'boom', text: 'boom' } as never) : ({ result: 'ok', text: 'ok' } as never)
  })
  on('process.run', ($, e) => {
    const line = e.argv.join(' ')
    if (e.argv[0] === 'cmd.exe' || e.argv[0] === 'rm') {
      const path = normPath(e.argv[e.argv.length - 1] ?? '')
      if (world.undeletable.has(pathKey(path))) return fail()
      world.removed.push(path)
      world.log.push(`remove ${path}`)
      world.files.delete(pathKey(path))
      return ok('')
    }
    if (e.argv[0] === 'git') world.gitCalls.push(line)
    const git = world.git
    if (git === null) return fail()
    // The dock's git calls take no optional lock (I-2): a plain `git status` would take .git/index.lock.
    if (line === 'git --no-optional-locks rev-parse --show-toplevel') return ok(`${git.top}\n`)
    if (line === 'git --no-optional-locks rev-parse --path-format=absolute --git-common-dir') return ok(`${git.common}\n`)
    if (line === 'git --no-optional-locks branch --show-current') return ok(`${git.branch}\n`)
    if (line === 'git --no-optional-locks status --porcelain') return ok(git.porcelain)
    if (line.startsWith('git --no-optional-locks rev-list --left-right --count')) return git.counts === null ? fail() : ok(git.counts)
    return fail()
  })
  on('fs.list', ($, e) => {
    const folder = pathKey(e.path ?? '')
    const entries = [...world.files.values()]
      .filter(file => pathKey(dirOf(file.path)) === folder)
      .map(file => ({ name: baseOf(file.path), kind: 'file' as const, size: file.text.length, mtimeMs: 0, isLink: false }))
    return (entries.length === 0 ? { deny: `ENOENT: ${e.path}` } : { value: entries }) as never
  })
  on('fs.exists', ($, e) => ({ value: world.files.has(pathKey(e.path)) }) as never)
  on('fs.read', ($, e) => {
    if (world.deniedReads.has(pathKey(e.path))) return { deny: `EACCES: permission denied, open '${e.path}'` } as never
    const file = world.files.get(pathKey(e.path))
    return (file === undefined ? { deny: `ENOENT: ${e.path}` } : { value: file.text }) as never
  })
  on('fs.stat', ($, e) => {
    const path = normPath(e.path)
    const mapped = Object.entries(init.realPaths ?? {}).find(([from]) => isInside(path, from))
    const realPath = mapped === undefined ? path : normPath(mapped[1]) + path.slice(normPath(mapped[0]).length)
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath } } as never
  })
  on('fs.write', ($, e) => {
    if (world.deniedWrites.has(pathKey(e.path))) return { deny: `EACCES: permission denied, open '${e.path}'` } as never
    const path = normPath(e.path)
    world.log.push(`write ${path}`)
    world.writes.push({ path, text: e.text })
    world.put(e.path, e.text)
    return { value: undefined } as never
  })

  return world
}

/** context-meter as agent-dock sees it: the state values it publishes. Self-contained, as an inline plugin must be. */
export const METER = {
  name: 'context-meter',
  register(on: On) {
    on('session.start', async ($, e, next) => {
      await $.state.set({ plugin: 'context-meter', key: 'percent' } as never, 61 as never)
      await $.state.set({ plugin: 'context-meter', key: 'threshold' } as never, 60 as never)
      await $.state.set({ plugin: 'context-meter', key: 'phase' } as never, 'writing' as never)
      await $.state.set({ plugin: 'context-meter', key: 'lastDoc' } as never, 'C:/r/handoffs/H.md' as never)
      return next(e)
    })
  },
}

/**
 * Reports each write of agent-dock's `board` as a `board` status line, which dockWorld records in
 * `world.statuses`. Self-contained, as an inline plugin must be: it cannot share a counter with the test.
 */
export const BOARD_WRITES = {
  name: 'board-writes',
  register(on: On) {
    on('state.set', async ($, e, next) => {
      const write = e as unknown as { plugin: string; key: string }
      if (write.plugin === 'agent-dock' && write.key === 'board') $.ui.status('board')
      return next(e)
    })
  },
}

/**
 * Reports each write of agent-dock's `owner` as an `owner=<name>` status line, which dockWorld records in
 * `world.statuses`. Self-contained, as an inline plugin must be.
 */
export const OWNER_WRITES = {
  name: 'owner-writes',
  register(on: On) {
    on('state.set', async ($, e, next) => {
      const write = e as unknown as { plugin: string; key: string; value: unknown }
      if (write.plugin === 'agent-dock' && write.key === 'owner') $.ui.status(`owner=${String(write.value)}`)
      return next(e)
    })
  },
}

/**
 * Reports each write of agent-dock's `board` as a `spend=<json>` status line, which dockWorld records in
 * `world.statuses`. Self-contained, as an inline plugin must be.
 */
export const SPEND_WRITES = {
  name: 'spend-writes',
  register(on: On) {
    on('state.set', async ($, e, next) => {
      const write = e as unknown as { plugin: string; key: string; value: { spend?: unknown } }
      if (write.plugin === 'agent-dock' && write.key === 'board') $.ui.status(`spend=${JSON.stringify(write.value.spend)}`)
      return next(e)
    })
  },
}

/** The spend of the last board written, as SPEND_WRITES reported it. */
export const spendOf = (world: DockWorld): DockSpend | null => {
  const last = world.statuses.filter(text => text?.startsWith('spend=') === true).at(-1)
  return last === undefined ? null : (JSON.parse(last.slice('spend='.length)) as DockSpend)
}
