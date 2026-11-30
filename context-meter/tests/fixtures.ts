import type { On, RenderInput, SessionStartInput } from 'claude-code'

import { baseOf, dirOf, isInside, normPath, pathKey } from '../hooks/paths'

export const REPO = 'C:/Users/X/OneDrive - Contoso Company/repo'
export const CWD = `${REPO}/apps/web`
export const HOME = 'C:/Users/X'
export const DREAM_FILE = `${HOME}/.claude/context-meter/dream.json`
export const PROJECTS = `${HOME}/.claude/projects`

/** One `$.agent.spawn`, as the hook beneath the plugin received it. */
export type Spawn = { prompt: string; description: string; subagentType?: string; model?: string }
export const SESSION: SessionStartInput = { surface: 'terminal', isInteractive: true, cwd: CWD }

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

export const turnDone = (turnId: string, answer = '') => ({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' }) as never

const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

export type ForkAnswer = { isAnswered: true; text: string } | { isAnswered: false; reason: string }

/** The world beneath context-meter, in memory: what `$` answers, and what the plugin did. */
export type MeterWorld = {
  files: Map<string, { path: string; text: string }>
  /** Each file's change time in ms, by `pathKey`; a file left out reads 0. */
  mtimes: Map<string, number>
  /** Empty folders `$.fs.list` shows: a folder holding a file shows by itself. */
  dirs: string[]
  cwd: string
  percent: number
  gitTop: string | null
  fork: ForkAnswer
  clearFails: boolean
  forkPrompts: string[]
  writes: string[]
  commands: string[]
  registered: string[]
  submitted: string[]
  /** Each `$.agent.spawn`, as asked. */
  spawns: Spawn[]
  /** What `$.command.list()` lists, by name: the installed skills. */
  listed: string[]
  /** What `$.agent.spawn` answers `{ deny }` with, per spawn; undefined starts it. */
  denySpawn: (spawn: Spawn) => string | undefined
  /** The error `$.agent.spawn` throws, per spawn; undefined throws none. */
  throwSpawn: (spawn: Spawn) => string | undefined
  /** Folders `$.fs.list` refuses to read, by path. */
  unreadable: string[]
  /** Each `$.ui.log` line. */
  notes: string[]
  /** Each `$.ui.toast` text. */
  toasts: string[]
  /** In order: `command <name>`, `submit`, `spawn <type>`, and each `$.ui.status` line (`state <key>=<json>` from STATE_WRITES). */
  log: string[]
  /** Holds the fork's answer back until the returned function is called. */
  holdFork: () => () => void
}

export const DEFAULT_FORK: ForkAnswer = { isAnswered: true, text: JSON.stringify({ topic: 'build band', markdown: '# Handoff\n' }) }

export function meterWorld(
  on: On,
  init: {
    files?: Record<string, string>
    cwd?: string
    percent?: number
    gitTop?: string | null
    fork?: ForkAnswer
    clearFails?: boolean
    realPaths?: Record<string, string>
    /** What `$.command.list()` lists; default the two learning skills. */
    listed?: string[]
    /** USERPROFILE; left out, the environment names no home, so no handoff is counted toward a dream. */
    home?: string
    /** Change times in ms, by path. */
    mtimes?: Record<string, number>
    /** Empty folders, by path. */
    dirs?: string[]
    /** CLAUDE_CONFIG_DIR; left out, it is unset. */
    configDir?: string
  } = {},
): MeterWorld {
  const world: MeterWorld = {
    files: new Map(Object.entries(init.files ?? {}).map(([path, text]) => [pathKey(path), { path: normPath(path), text }])),
    mtimes: new Map(Object.entries(init.mtimes ?? {}).map(([path, ms]) => [pathKey(path), ms])),
    dirs: (init.dirs ?? []).map(normPath),
    cwd: init.cwd ?? CWD,
    percent: init.percent ?? 10,
    gitTop: init.gitTop === undefined ? REPO : init.gitTop,
    fork: init.fork ?? DEFAULT_FORK,
    clearFails: init.clearFails ?? false,
    forkPrompts: [],
    writes: [],
    commands: [],
    registered: [],
    submitted: [],
    spawns: [],
    listed: init.listed ?? ['skillhub-log', 'dream'],
    denySpawn: () => undefined,
    throwSpawn: () => undefined,
    unreadable: [],
    notes: [],
    toasts: [],
    log: [],
    holdFork: () => {
      let release = (): void => undefined
      forkGate = new Promise<void>(resolve => {
        release = resolve
      })
      return () => release()
    },
  }
  let forkGate: Promise<void> = Promise.resolve()

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  on('ui.status', ($, e) => {
    world.log.push(String(e.text))
    return { value: undefined } as never
  })
  on('ui.log', ($, e) => {
    world.notes.push(e.text)
    return { value: undefined } as never
  })
  on('ui.toast', ($, e) => {
    world.toasts.push(e.text)
    return { value: undefined } as never
  })
  on('command.list', () => ({ value: world.listed.map(name => ({ name, description: name, source: 'user' })) }) as never)
  // The kit hands this hook the Agent tool's input (`subagent_type`), and keeps `agentId` for core alone to set.
  on('agent.spawn', ($, e) => {
    const asked = e as unknown as { prompt: string; description: string; subagentType?: string; subagent_type?: string; model?: string }
    const spawn: Spawn = { prompt: asked.prompt, description: asked.description, subagentType: asked.subagentType ?? asked.subagent_type, model: asked.model }
    world.spawns.push(spawn)
    world.log.push(`spawn ${spawn.subagentType}`)
    const thrown = world.throwSpawn(spawn)
    if (thrown !== undefined) throw new Error(thrown)
    const deny = world.denySpawn(spawn)
    return deny === undefined ? { model: 'test-model' } : { deny }
  })
  on('env.get', ($, e) => ({ value: e.name === 'USERPROFILE' ? init.home : e.name === 'CLAUDE_CONFIG_DIR' ? init.configDir : undefined }) as never)
  on('session.id', () => ({ value: 'session-1' }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: [''] }) as never)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, tokens: world.percent * 2_000, percent: world.percent }, rateLimits: [] } }) as never)
  on('session.cwd', () => ({ value: world.cwd }) as never)
  on('command.register', ($, e) => {
    world.registered.push(e.name)
    return { value: { command: e.name } } as never
  })
  on('command.run', ($, e) => {
    world.commands.push(e.command)
    world.log.push(`command ${e.command}`)
    if (e.command === 'clear' && world.clearFails) throw new Error('clear refused by the test')
    return { text: '' }
  })
  on('prompt.submit', ($, e) => {
    world.submitted.push(e.text)
    world.log.push('submit')
    return { text: e.text }
  })
  on('model.fork', async ($, e) => {
    world.forkPrompts.push(e.prompt)
    await forkGate
    return { value: { ...world.fork, usage: USAGE } } as never
  })
  on('process.run', ($, e) => {
    const isTop = e.argv.join(' ') === 'git rev-parse --show-toplevel' && world.gitTop !== null
    return { value: { exitCode: isTop ? 0 : 128, stdout: isTop ? `${world.gitTop}\n` : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('fs.list', ($, e) => {
    const folder = normPath(e.path ?? world.cwd)
    const key = pathKey(folder)
    if (world.unreadable.some(path => pathKey(path) === key)) throw new Error(`EACCES: ${folder}`)
    const entries = new Map<string, { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }>()
    const addDirOf = (path: string): void => {
      if (!pathKey(path).startsWith(`${key}/`)) return
      const name = normPath(path).slice(folder.length + 1).split('/')[0] ?? ''
      if (name !== '' && !entries.has(name)) entries.set(name, { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
    }
    for (const file of world.files.values()) {
      if (pathKey(dirOf(file.path)) === key) {
        const name = baseOf(file.path)
        entries.set(name, { name, kind: 'file', size: file.text.length, mtimeMs: world.mtimes.get(pathKey(file.path)) ?? 0, isLink: false })
      } else {
        addDirOf(file.path)
      }
    }
    for (const dir of world.dirs) addDirOf(dir)
    return { value: [...entries.values()] } as never
  })
  on('fs.read', ($, e) => {
    const file = world.files.get(pathKey(e.path))
    return (file === undefined ? { deny: `ENOENT: ${e.path}` } : { value: file.text }) as never
  })
  on('fs.stat', ($, e) => {
    const path = normPath(e.path)
    const mapped = Object.entries(init.realPaths ?? {}).find(([from]) => isInside(path, from))
    const realPath = mapped === undefined ? path : normPath(mapped[1]) + path.slice(normPath(mapped[0]).length)
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath } } as never
  })
  on('fs.exists', ($, e) => ({ value: world.files.has(pathKey(e.path)) }) as never)
  on('fs.write', ($, e) => {
    world.writes.push(normPath(e.path))
    world.files.set(pathKey(e.path), { path: normPath(e.path), text: e.text })
    return { value: undefined } as never
  })

  return world
}

/**
 * Reports each write of context-meter's state as a `state <key>=<json>` status line, which meterWorld
 * records in `world.log`. Self-contained, as an inline plugin must be: it cannot share a list with the test.
 */
export const STATE_WRITES = {
  name: 'state-writes',
  register(on: On) {
    on('state.set', async ($, e, next) => {
      const write = e as unknown as { plugin: string; key: string; value: unknown }
      if (write.plugin === 'context-meter') $.ui.status(`state ${write.key}=${JSON.stringify(write.value)}`)
      return next(e)
    })
  },
}

/**
 * Stands for the state a previous load left behind: the first read of context-meter's phase answers
 * `writing`, as `$.state` (which survives a reload) would after a reload mid-handoff.
 */
export const LEFT_WRITING = {
  name: 'left-writing',
  register(on: On) {
    let isAnswered = false
    on('state.get', async ($, e, next) => {
      const ref = e as unknown as { plugin: string; key: string }
      if (isAnswered || ref.plugin !== 'context-meter' || ref.key !== 'phase') return next(e)
      isAnswered = true
      return { value: { value: 'writing', version: 3 } } as never
    })
  },
}

/** As LEFT_WRITING, for a handoff that was queued behind a turn. */
export const LEFT_QUEUED = {
  name: 'left-queued',
  register(on: On) {
    let isAnswered = false
    on('state.get', async ($, e, next) => {
      const ref = e as unknown as { plugin: string; key: string }
      if (isAnswered || ref.plugin !== 'context-meter' || ref.key !== 'phase') return next(e)
      isAnswered = true
      return { value: { value: 'queued', version: 3 } } as never
    })
  },
}

/** Stands for the exchanges a previous load kept in `$.state`, which survives a reload: the first read of them answers these. */
export const LEFT_EXCHANGES = {
  name: 'left-exchanges',
  register(on: On) {
    let isAnswered = false
    on('state.get', async ($, e, next) => {
      const ref = e as unknown as { plugin: string; key: string }
      if (isAnswered || ref.plugin !== 'context-meter' || ref.key !== 'exchanges') return next(e)
      isAnswered = true
      return { value: { value: [{ prompt: 'kept before the reload', reply: 'its reply' }], version: 3 } } as never
    })
  },
}
