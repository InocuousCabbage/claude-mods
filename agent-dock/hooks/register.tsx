import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderViewport, Timer } from 'claude-code'

import type { DockBoard, DockLimits, DockRecord, DockSpend, DockView } from '../types'
import {
  agentsOf,
  closeAgentPermission,
  isListed,
  mergeList,
  noteAgentActivity,
  noteAgentTool,
  openAgentPermission,
  pruneTracks,
  publishedAgentsOf,
  seedTracks,
  stepRow,
  type AgentTrack,
  type ListedAgent,
  type RowStatus,
  visibleAgentsOf,
} from './agents'
import { actionText, initialActivity, stepActivity, type Activity, type ActivityEvent } from './activity'
import { isPlainFileName, removeArgv, statusDirOf, type Listed } from './files'
import { aheadBehindOf, dirtyOf, mainCopyOf, type GitFacts } from './git'
import { denyReasonOf, guardVerdictOf, ownerOf, SHELL_TOOLS, worktreePromptOf } from './guard'
import { baseOf, joinPath, normPath, pathKey } from './paths'
import { agoText, countsOf, durationText, groupsOf, headerText, keptAreaOf, nameOf, projectOf, rowsOf, type Row } from './project'
import { fileNameOf, handoffOf, livenessOf, parseRecord } from './record'
import { addUsd, budgetOf, DEFAULT_BUDGET, isOverLimit, ledgerText, limitsOf, monthOf, parseLedger, SPEND_MS, spendDirOf, stepSpend, windowsOf } from './spend'
import { AGENT_LOOK, agentDetailOf, agentLookOf, collapsedAgentsOf, detailLinesOf, fitOf, lookOf, spendLinesOf, type AgentLook } from './view'

const boardAtom = atom({ plugin: 'agent-dock', key: 'board' } as const, {
  now: 0,
  selfId: '',
  records: [],
  spend: { month: '', extraUsd: 0, budget: DEFAULT_BUDGET },
} as DockBoard)
const viewAtom = atom({ plugin: 'agent-dock', key: 'view' } as const, { project: null } as DockView)
const ownerAtom = atom({ plugin: 'agent-dock', key: 'owner' } as const, '')
const meterPercent = atom({ plugin: 'context-meter', key: 'percent' } as const, -1)
const meterThreshold = atom({ plugin: 'context-meter', key: 'threshold' } as const, 50)
const meterPhase = atom({ plugin: 'context-meter', key: 'phase' } as const, 'none')
const meterLastDoc = atom({ plugin: 'context-meter', key: 'lastDoc' } as const, '')

export const PANE = 'agent-dock'
export const TICK_MS = 2_000
export const WRITE_MS = 5_000
export const GIT_MS = 30_000

/** While a call's permission check answered `ask`, the band is sampled this often (probe 6). */
export const SAMPLE_MS = 1_000
/** How long after asking for a redraw a sample looks whether the band drew. */
export const SAMPLE_WAIT_MS = 500
/** Samples in a row with no band drawn before a dialog counts as up: one miss can be a slow frame. */
export const ASK_MISSES = 2
/** How long a queued worktree move holds off another: the prompt waits for the session to be idle. */
export const MOVE_WAIT_MS = 120_000

/** A call whose permission check answered `ask`, while it runs: whether a dialog is up shows in the band (probe 6). */
type PendingAsk = {
  tool: string
  /** The loop the call runs in: an agent's id, or undefined on the main loop. */
  agentId: string | undefined
  misses: number
  isNoted: boolean
  /** The agent the dialog was marked on, when it was an agent's; undefined when the main loop's. */
  notedAgentId: string | undefined
}

// Module state. `register` resets every one of these first, so a reload or a fresh test starts clean.
let dir: string | null = null
let sessionId = ''
let startedAt = 0
let part = 1
let continuedFrom: string | null = null
let nameOverride: string | null = null
let firstPrompt: string | null = null
let share = false
/** The name of the live session that owns this session's working copy while this one is second; '' otherwise. */
let ownerName = ''
let home: string | null = null
let cwd = ''
let activity: Activity = initialActivity(0)
let git: GitFacts | null = null
/** The folder the last good git facts were read in: a failed refresh there keeps them. */
let gitCwd: string | null = null
let gitCheckedAt = Number.NEGATIVE_INFINITY
let isGitStale = true
/** The main copy and area of the last record built: a move to a worktree root keeps that area. */
let lastProject: { mainCopy: string | null; area: string | null } | null = null
let lastWriteAt = Number.NEGATIVE_INFINITY
let lastShape = ''
let isPublishing = false
let isAgain = false
/** The last record a publish built: what a session's end marks ended, with no fresh engine reads. */
let lastRecord: DockRecord | null = null
/** Set when the session ends (not at a /clear or a /resume): nothing publishes after it, so no tick brings the file back. */
let isEnded = false
/** The file a /clear or a /resume left under the old id, removed once the file under the new id is written. */
let movedFrom: string | null = null
/** Chunks `turn.step` streamed, counted without touching `$`; the tick turns a change into activity. */
let stepChunks = 0
let stepChunksSeen = 0
/** What the board last drew from: the board is written only when this changes. */
let lastDrawKey = ''
let tickTimer: Timer | undefined
/** Publish failures already sent to the debug log since this load: each distinct one is sent once. */
let loggedFailures = new Set<string>()
/** Set while a worktree move's prompt is queued: one move at a time. */
let isMoveQueued = false
let moveTimer: Timer | undefined
/** Set once a render has seen the fullscreen layout and the pane was opened for it: once per load. */
let hasAutoOpened = false
/** Calls whose permission check answered `ask`, by tool_use_id, until each call ends. */
let pendingAsks = new Map<string, PendingAsk>()
/** Every draw of agent-dock's band, counted without touching `$`. */
let bandDraws = 0
/** Samples the band while a call is pending; cancelled when none is. */
let sampler: Timer | undefined
/** This session's agents by id: the list's word for each, and what its own events showed (spec 5.6). */
let agentTracks = new Map<string, AgentTrack>()
/** The last answer of `$.agent.list()`: a call that fails keeps it. */
let agentList: ListedAgent[] = []
/** Chunks each agent's `turn.step` streamed, counted without touching `$`; the tick turns a change into that agent's activity. */
let agentSteps = new Map<string, number>()
let agentStepsSeen = new Map<string, number>()
/** The row's combined status as last built: its `since` moves only when it changes (spec 5.1). */
let lastRow: RowStatus | null = null
/** The monthly extra-usage budget from `/config` (spec 5.7). */
let budget = DEFAULT_BUDGET
/** The session's cost at the last reading: the baseline the next one is measured from; null until the first reading after a start, a reload or an id change. */
let lastUsd: number | null = null
/** This session's extra usage this month, and the `<month>|<session id>` its file belongs to. */
let extraUsd = 0
let ledgerKey = ''
/** What this session's ledger file holds, as last read or written; 0 when there is none. */
let writtenExtra = 0
/** This session's latest reading of the limit windows. */
let limits: DockLimits | null = null
/** Extra usage counted while this session's own ledger file could not be read: added to what the file holds once it is. */
let pendingUsd = 0
/** Consecutive reads of this session's own ledger file that gave text that is not a whole entry. */
let ownFileTries = 0
/** The month's extra usage summed over its ledger folder, the month it is for, and when it was summed. */
let monthTotal = 0
let monthTotalOf = ''
let spendSummedAt = Number.NEGATIVE_INFINITY
/** The month a full window was last reported to the debug log in: once a month. */
let fullLoggedMonth = ''

/** Sends a failure that would otherwise be swallowed to the debug log alone (no tokens), once per distinct message per load. */
function logFailure($: EngineInterface, error: unknown, what = 'publish'): void {
  const text = `${what} failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2_000)
  if (loggedFailures.has(text)) return
  loggedFailures.add(text)
  try {
    $.ui.log(text, { to: 'debug' })
  } catch {
    // The debug log is best effort: a failure to report must not become a failure to publish.
  }
}

async function homeOf($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  return home === undefined || home === '' ? null : normPath(home)
}

/** Writes in place: the mod API has no rename, and a reader skips a half-written file until its next read. */
async function writeRecord($: EngineInterface, dir: string, record: DockRecord): Promise<void> {
  await $.fs.write(joinPath(dir, fileNameOf(record.sessionId)), `${JSON.stringify(record, null, 2)}\n`)
}

/** Every `.json` file in the folder with its record, or null for one that is not a whole v1 record. A missing folder lists nothing. */
async function readRecords($: EngineInterface, dir: string): Promise<Listed[]> {
  const entries = await $.fs.list(dir).catch(() => [])
  return Promise.all(
    entries
      .filter(entry => entry.kind === 'file' && entry.name.toLowerCase().endsWith('.json'))
      .map(async entry => {
        const path = joinPath(dir, entry.name)
        return { path, record: parseRecord(String(await $.fs.read(path).catch(() => ''))) }
      }),
  )
}

/** Removes a status file. Only a plain session-id name is ever handed to the host's shell (F-M6). */
async function removeFile($: EngineInterface, path: string): Promise<void> {
  if (!isPlainFileName(baseOf(path))) return
  await $.process.run(removeArgv(path), { timeoutMs: 10_000 }).catch(() => undefined)
}

/** Where a folder really is, every link followed; the spelling given when that cannot be told. */
async function realPathOf($: EngineInterface, path: string): Promise<string> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => null)
  return stat?.realPath === undefined ? path : normPath(stat.realPath)
}

async function gitFactsOf($: EngineInterface, cwd: string): Promise<GitFacts | null> {
  // No optional locks: a plain `git status` writes the index under .git/index.lock, which can fail the model's own git commands.
  const git = async (...args: string[]): Promise<string | null> => {
    const run = await $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 10_000 }).catch(() => null)
    return run !== null && run.exitCode === 0 ? run.stdout : null
  }
  const top = await git('rev-parse', '--show-toplevel')
  if (top === null || top.trim() === '') return null
  const topText = normPath(top.trim())
  const common = await git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const mainText = common === null ? topText : mainCopyOf(common, topText)
  const workingCopy = await realPathOf($, topText)
  const mainCopy = pathKey(mainText) === pathKey(topText) ? workingCopy : await realPathOf($, mainText)
  const branch = (await git('branch', '--show-current'))?.trim() || null
  const status = await git('status', '--porcelain')
  const counts =
    (await git('rev-list', '--left-right', '--count', '@{upstream}...HEAD')) ?? (await git('rev-list', '--left-right', '--count', 'main...HEAD'))
  return {
    workingCopy,
    mainCopy,
    branch,
    dirty: status === null ? 0 : dirtyOf(status),
    ...(counts === null ? { ahead: 0, behind: 0 } : aheadBehindOf(counts)),
  }
}

async function recordAt($: EngineInterface, at: number): Promise<DockRecord> {
  const fromMeter = await read($, meterPercent)
  const percent = fromMeter >= 0 ? fromMeter : ((await $.session.usage()).context.percent ?? 0)
  const threshold = await read($, meterThreshold)
  const lastDoc = await read($, meterLastDoc)
  const workingCopy = git?.workingCopy ?? null
  const mainCopy = git?.mainCopy ?? null
  const computed = projectOf(cwd, workingCopy, mainCopy)
  const project = { ...computed, area: keptAreaOf({ cwd, workingCopy, mainCopy, area: computed.area }, lastProject) }
  lastProject = { mainCopy, area: project.area }
  const agents = publishedAgentsOf(agentTracks, at)
  const row = stepRow(lastRow, activity, agents, at)
  lastRow = row
  return {
    v: 1,
    sessionId,
    continuedFrom,
    part,
    name: nameOf({ override: nameOverride, branch: git?.branch ?? null, firstPrompt, cwd }),
    startedAt,
    cwd,
    workingCopy,
    mainCopy,
    project,
    branch: git?.branch ?? null,
    status: row.status,
    statusSince: row.since,
    detail: row.detail,
    lastAction: activity.lastAction,
    context: { percent, threshold, handoff: handoffOf(await read($, meterPhase), percent, threshold) },
    lastDoc: lastDoc === '' ? null : lastDoc,
    git: git === null ? null : { ahead: git.ahead, behind: git.behind, dirty: git.dirty },
    share,
    agents,
    limits: limits ?? { fiveHour: null, sevenDay: null },
    updatedAt: at,
  }
}

/**
 * What the dock would draw from these records at `at`: each record less `updatedAt`, its liveness, the time in its
 * status and the age of its last action, plus the month's spend. The board is written only when this changes.
 */
const drawKeyOf = (selfId: string, records: readonly DockRecord[], at: number, spend: DockSpend): string =>
  JSON.stringify({
    selfId,
    spend,
    rows: records.map(record => [
      { ...record, updatedAt: undefined },
      livenessOf(record, at),
      durationText(at - record.statusSince),
      record.lastAction ? agoText(at - record.lastAction.at) : null,
      // Agent lines: which are still shown (an ended one for 60 s), their time, and the age of their last action.
      visibleAgentsOf(record, at).map(agent => [
        agent.id,
        AGENT_LOOK[agent.state].showsTime ? agoText(at - agent.startedAt) : null,
        agent.lastAction ? agoText(at - agent.lastAction.at) : null,
      ]),
    ]),
  })

/** A queued worktree move stops holding off another: the block lifted, the prompt failed, or its wait ran out. */
function endMoveWait(): void {
  isMoveQueued = false
  moveTimer?.cancel()
  moveTimer = undefined
}

/** Folds the latest `$.agent.list()` into the tracks; a call that fails keeps the last list (spec 5.6). */
async function readAgents($: EngineInterface, at: number): Promise<void> {
  const list = await $.agent.list().catch(error => {
    logFailure($, error, 'agent list')
    return null
  })
  if (list !== null) agentList = list.map(({ id, description, type, status }) => ({ id, description, type, status }))
  agentTracks = pruneTracks(mergeList(agentTracks, agentList, at), at)
  for (const id of [...agentSteps.keys()]) {
    if (agentTracks.has(id)) continue
    agentSteps.delete(id)
    agentStepsSeen.delete(id)
  }
}

/** A line for the debug log alone (no tokens), best effort. */
function logNote($: EngineInterface, text: string): void {
  try {
    $.ui.log(text, { to: 'debug' })
  } catch {
    // The debug log is best effort.
  }
}

/** The month's extra usage: the sum over its ledger folder. A file that is not a whole v1 entry counts nothing (spec 3.1). */
async function sumLedger($: EngineInterface, folder: string): Promise<number> {
  const entries = await $.fs.list(folder).catch(() => [])
  let total = 0
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.toLowerCase().endsWith('.json')) continue
    total = addUsd(total, parseLedger(String(await $.fs.read(joinPath(folder, entry.name)).catch(() => ''))) ?? 0)
  }
  return total
}

/** After this many unparseable tries in a row, a session's own file is taken as nothing (the month's sum already counts it so). */
const OWN_FILE_TRIES = 3

/** What this session's own ledger file holds: 0 when it is absent, null while it cannot be told yet (a failed read, or a half-written file). */
async function heldLedgerOf($: EngineInterface, path: string): Promise<number | null> {
  try {
    if (!(await $.fs.exists(path))) return 0
    const text = String(await $.fs.read(path))
    const held = parseLedger(text)
    if (held !== null || text.trim() === '') {
      ownFileTries = 0
      return held ?? 0
    }
    ownFileTries += 1
    if (ownFileTries >= OWN_FILE_TRIES) {
      ownFileTries = 0
      return 0
    }
    logFailure($, new Error('not a whole ledger entry'), 'spend read')
  } catch (error) {
    ownFileTries = 0
    logFailure($, error, 'spend read')
  }
  return null
}

/** Reads this session's cost and windows, and counts what it spent while a window was full into the month's ledger (spec 5.7). */
async function tickSpend($: EngineInterface, at: number): Promise<void> {
  const usage = await $.session.usage().catch(() => null)
  if (usage === null) return
  limits = limitsOf(usage.rateLimits)
  if (home === null || sessionId === '') return
  const month = monthOf(at)
  const folder = spendDirOf(home, month)
  const path = joinPath(folder, fileNameOf(sessionId))
  if (ledgerKey !== `${month}|${sessionId}`) {
    // A reload adds to its own file; a new id or a new month starts from nothing. Only an absent file is $0: a read that
    // fails, or a file that is not a whole entry, leaves the key unsettled (the spend waits in `pendingUsd`, nothing is
    // written) and is tried again next tick, so a larger recorded total is never overwritten.
    const held = await heldLedgerOf($, path)
    if (held !== null) {
      ledgerKey = `${month}|${sessionId}`
      extraUsd = addUsd(held, pendingUsd)
      writtenExtra = held
      pendingUsd = 0
    }
  }
  const isFull = isOverLimit(usage.rateLimits)
  if (isFull && fullLoggedMonth !== month) {
    fullLoggedMonth = month
    const reading = usage.rateLimits.map(window => `${window.kind} ${window.percentUsed}%`).join(', ')
    logNote($, `agent-dock: a limit window is full (${reading}); this session's spend counts as extra usage for ${month}`)
  }
  if (usage.cost !== undefined) {
    const step = stepSpend(lastUsd, usage.cost.usd)
    lastUsd = step.lastUsd
    if (isFull && step.added > 0) {
      if (ledgerKey === `${month}|${sessionId}`) extraUsd = addUsd(extraUsd, step.added)
      else pendingUsd = addUsd(pendingUsd, step.added)
    }
  }
  let hasWritten = false
  if (ledgerKey === `${month}|${sessionId}` && extraUsd !== writtenExtra) {
    try {
      await $.fs.write(path, ledgerText({ v: 1, sessionId, month, extraUsd, updatedAt: at }))
      writtenExtra = extraUsd
      hasWritten = true
    } catch (error) {
      logFailure($, error, 'spend write')
    }
  }
  if (hasWritten || month !== monthTotalOf || at - spendSummedAt >= SPEND_MS) {
    monthTotal = await sumLedger($, folder)
    monthTotalOf = month
    spendSummedAt = at
  }
}

async function refreshBoard($: EngineInterface, at: number): Promise<void> {
  if (dir === null) return
  const kept: DockRecord[] = []
  for (const { path, record } of await readRecords($, dir)) {
    if (record === null) continue
    if (record.sessionId !== sessionId && livenessOf(record, at) === 'gone') {
      await removeFile($, path)
      continue
    }
    kept.push(record)
  }
  // The owner check runs on every refresh: the board may skip a write, the guard may not.
  const owner = ownerOf({ sessionId, startedAt, workingCopy: git?.workingCopy ?? null, share, continuedFrom }, kept, at)
  const nextOwner = owner?.name ?? ''
  if (nextOwner !== ownerName) {
    ownerName = nextOwner
    if (nextOwner === '') endMoveWait()
    await update($, ownerAtom, () => nextOwner)
  }
  const spend: DockSpend = { month: monthTotalOf === '' ? monthOf(at) : monthTotalOf, extraUsd: monthTotal, budget }
  const drawKey = drawKeyOf(sessionId, kept, at, spend)
  if (drawKey !== lastDrawKey) {
    const board: DockBoard = { now: at, selfId: sessionId, records: kept, spend }
    await update($, boardAtom, () => board)
    lastDrawKey = drawKey
  }
}

/** Queues the prompt that moves this session into its own worktree: one move at a time (#25). */
function moveToWorktree($: EngineInterface): string {
  if (git === null || home === null) return 'This session is not in a git repository.'
  // The prompt waits for the session to be idle, so nothing shows at once: a second press would queue a second move.
  if (isMoveQueued) return 'A worktree move is already queued.'
  isMoveQueued = true
  moveTimer?.cancel()
  moveTimer = $.clock.after(MOVE_WAIT_MS, () => {
    isMoveQueued = false
    moveTimer = undefined
  })
  const text = worktreePromptOf({ home, repo: baseOf(git.mainCopy), name: nameOf({ override: nameOverride, branch: git.branch, firstPrompt, cwd }) })
  // Not from here: a prompt submitted inside a command.run hook would wait on the turn that hook holds, so it goes from a later event.
  $.clock.after(1, () => {
    void $.prompt.submit({ text, asUser: true }).catch(error => {
      endMoveWait()
      logFailure($, error, 'worktree prompt')
    })
  })
  return 'Moving this session to its own worktree: the prompt is queued.'
}

async function publishOnce($: EngineInterface, force: boolean): Promise<void> {
  if (dir === null) return
  const at = await $.clock.now()
  const id = await $.session.id()
  // The session's folder: root() follows a worktree move, /cd and a host's directory change (a shell cd does not move it).
  const here = normPath(await $.session.root())
  if (here !== cwd) {
    cwd = here
    isGitStale = true
  }
  let mustWrite = force
  if (sessionId !== '' && id !== sessionId) {
    // The first reading under the new id only sets the baseline (spec 5.7).
    lastUsd = null
    pendingUsd = 0
    ownFileTries = 0
    movedFrom = joinPath(dir, fileNameOf(sessionId))
    continuedFrom = sessionId
    part += 1
    mustWrite = true
    // The /clear or /resume behind a new id reset `$.state` (probe 8): the board goes out again, and the owner is written back.
    lastDrawKey = ''
    const owner = ownerName
    await update($, ownerAtom, () => owner)
  }
  sessionId = id
  if (isGitStale || at - gitCheckedAt >= GIT_MS) {
    const facts = await gitFactsOf($, cwd)
    // A refresh that fails in the folder of the last good facts keeps them: a moment's git failure must not lift the guard.
    if (facts !== null || cwd !== gitCwd) git = facts
    if (facts !== null) gitCwd = cwd
    gitCheckedAt = at
    isGitStale = false
  }
  await readAgents($, at)
  await tickSpend($, at)
  const record = await recordAt($, at)
  lastRecord = record
  if (isEnded) return
  try {
    const shape = JSON.stringify({ ...record, updatedAt: 0 })
    if (mustWrite || shape !== lastShape || at - lastWriteAt >= WRITE_MS) {
      await writeRecord($, dir, record)
      lastShape = shape
      lastWriteAt = at
    }
    if (movedFrom !== null) {
      await removeFile($, movedFrom)
      movedFrom = null
    }
  } finally {
    // The owner check runs though this session's own write failed: the guard must not freeze on a write error.
    await refreshBoard($, at)
  }
}

/** One publish at a time; a publish asked for meanwhile runs once more after it. Nothing publishes once the session ended. */
async function publish($: EngineInterface, force = false): Promise<void> {
  if (isEnded) return
  if (isPublishing) {
    isAgain = true
    return
  }
  isPublishing = true
  try {
    let isForced = force
    do {
      isAgain = false
      await publishOnce($, isForced)
      isForced = false
    } while (isAgain && !isEnded)
  } finally {
    isPublishing = false
  }
}

/** Publishes from a timer, outside the hook that noticed the change. */
function schedulePublish($: EngineInterface): void {
  $.clock.after(1, () => {
    void publish($, true).catch(error => logFailure($, error))
  })
}

async function note($: EngineInterface, event: ActivityEvent): Promise<void> {
  const before = `${activity.status}|${activity.detail ?? ''}`
  activity = stepActivity(activity, event)
  if (`${activity.status}|${activity.detail ?? ''}` !== before) schedulePublish($)
}

/**
 * Opens the pane unasked, once per load, the first time a render shows the fullscreen layout: only there is it
 * a sidebar (probe 3 saw an unasked pane drawn inline above the prompt on the main screen). From a timer, not the render.
 */
function openOnFullscreen($: EngineInterface, viewport: RenderViewport | undefined): void {
  if (hasAutoOpened || viewport?.isFullscreen !== true) return
  hasAutoOpened = true
  $.clock.after(1, () => {
    void $.ui.open({ id: PANE, title: 'Agent Dock', columns: 46 }).catch(error => logFailure($, error, 'open'))
  })
}

/** An agent whose dialog just closed was active now: it must not read stuck for the silence the dialog held. A pruned agent gets no track. */
function reopenedAgent(tracks: Map<string, AgentTrack>, id: string, at: number): Map<string, AgentTrack> {
  return tracks.has(id) ? noteAgentActivity(tracks, id, at) : tracks
}

/** Looks whether the band draws when asked to: it is not drawn while a permission dialog is up (probe 6). */
async function judgeAsks($: EngineInterface, hasDrawn: boolean): Promise<void> {
  const at = await $.clock.now()
  for (const ask of pendingAsks.values()) {
    if (hasDrawn) {
      ask.misses = 0
      if (!ask.isNoted) continue
      ask.isNoted = false
      if (ask.notedAgentId !== undefined) {
        agentTracks = reopenedAgent(closeAgentPermission(agentTracks, ask.notedAgentId), ask.notedAgentId, at)
        ask.notedAgentId = undefined
        // The silence the dialog held must not leave the waiting main loop stuck either.
        await note($, { kind: 'agent-activity', at })
        schedulePublish($)
      } else {
        await note($, { kind: 'unblocked', at })
      }
      continue
    }
    ask.misses += 1
    if (ask.misses < ASK_MISSES || ask.isNoted) continue
    ask.isNoted = true
    // An ask from a listed agent's loop marks that agent; any other marks the main loop (spec 5.6).
    if (ask.agentId !== undefined && isListed(agentTracks, ask.agentId)) {
      ask.notedAgentId = ask.agentId
      agentTracks = openAgentPermission(agentTracks, ask.agentId, ask.tool, at)
      schedulePublish($)
    } else {
      await note($, { kind: 'permission', at, tool: ask.tool })
    }
  }
}

/** One sample: ask for a redraw, and a moment later see whether the band drew. */
function sampleBand($: EngineInterface): void {
  const before = bandDraws
  $.ui.invalidate('ui.render')
  $.clock.after(SAMPLE_WAIT_MS, () => {
    void judgeAsks($, bandDraws !== before).catch(error => logFailure($, error, 'permission check'))
  })
}

/** Watches a call whose permission check answered `ask` until it ends; the sampler runs while any is watched. */
function watchAsk($: EngineInterface, toolUseId: string, tool: string, agentId: string | undefined): void {
  pendingAsks.set(toolUseId, { tool, agentId, misses: 0, isNoted: false, notedAgentId: undefined })
  if (sampler === undefined) sampler = $.clock.every(SAMPLE_MS, () => sampleBand($))
}

/** Forgets a call once it ends: a dialog marked on its agent is closed. The sampler stops once no call is watched. */
async function forgetAsk($: EngineInterface, toolUseId: string): Promise<void> {
  const ask = pendingAsks.get(toolUseId)
  pendingAsks.delete(toolUseId)
  // The ended call's mark was its loop's only one (one permission slot, one needs-you): another noted ask on that loop
  // goes back to un-noted, so the sampler marks it again while its dialog is still up.
  if (ask?.isNoted === true) {
    for (const other of pendingAsks.values()) {
      if (!other.isNoted || other.notedAgentId !== ask.notedAgentId) continue
      other.isNoted = false
      other.misses = 0
      other.notedAgentId = undefined
    }
  }
  if (pendingAsks.size === 0) {
    sampler?.cancel()
    sampler = undefined
  }
  if (ask?.notedAgentId !== undefined) {
    const at = await $.clock.now()
    agentTracks = reopenedAgent(closeAgentPermission(agentTracks, ask.notedAgentId), ask.notedAgentId, at)
    await note($, { kind: 'agent-activity', at })
    schedulePublish($)
  }
}

export const register: Register = (on, options) => {
  dir = null
  sessionId = ''
  startedAt = 0
  part = 1
  continuedFrom = null
  nameOverride = null
  firstPrompt = null
  share = false
  ownerName = ''
  home = null
  cwd = ''
  activity = initialActivity(0)
  git = null
  gitCwd = null
  gitCheckedAt = Number.NEGATIVE_INFINITY
  isGitStale = true
  lastProject = null
  lastWriteAt = Number.NEGATIVE_INFINITY
  lastShape = ''
  isPublishing = false
  isAgain = false
  lastRecord = null
  isEnded = false
  movedFrom = null
  stepChunks = 0
  stepChunksSeen = 0
  lastDrawKey = ''
  tickTimer = undefined
  loggedFailures = new Set()
  isMoveQueued = false
  moveTimer = undefined
  hasAutoOpened = false
  pendingAsks = new Map()
  bandDraws = 0
  sampler = undefined
  agentTracks = new Map()
  agentList = []
  agentSteps = new Map()
  agentStepsSeen = new Map()
  lastRow = null
  budget = budgetOf(options.monthlyBudget)
  lastUsd = null
  extraUsd = 0
  ledgerKey = ''
  writtenExtra = 0
  pendingUsd = 0
  ownFileTries = 0
  limits = null
  monthTotal = 0
  monthTotalOf = ''
  spendSummedAt = Number.NEGATIVE_INFINITY
  fullLoggedMonth = ''

  on('session.start', async ($, e, next) => {
    cwd = normPath(e.cwd)
    home = await homeOf($)
    dir = home === null ? null : statusDirOf(home)
    sessionId = await $.session.id()
    // When this process joined the copy (F-I1). usage().startedAt is a resumed session's FIRST launch, which would put a
    // `claude --resume` ahead of the session already working there. Module state keeps it across /clear and /resume.
    const now = await $.clock.now()
    startedAt = now
    activity = initialActivity(now)
    if (dir !== null) {
      // A reload starts here again: the session's own file keeps its place in the chain.
      const own = parseRecord(String(await $.fs.read(joinPath(dir, fileNameOf(sessionId))).catch(() => '')))
      if (own !== null) {
        startedAt = own.startedAt
        if (Number.isInteger(own.part) && own.part >= 1) part = own.part
        if (own.continuedFrom === null || typeof own.continuedFrom === 'string') continuedFrom = own.continuedFrom
        agentTracks = seedTracks(agentsOf(own), now)
      }
    }
    await $.command.register({ name: 'dock', description: 'Open the Agent Dock sidebar' })
    await $.command.register({ name: 'dock-name', description: 'Set how this session is named in the Agent Dock', argumentHint: '[name]' })
    await $.command.register({ name: 'worktree', description: 'Move this session into its own git worktree' })
    await $.command.register({ name: 'dock-share', description: 'Let this session write in a working copy another session owns', argumentHint: '[on|off]' })
    // The pane is not opened here: it opens unasked only once a render shows the fullscreen layout (openOnFullscreen).
    await publish($, true).catch(error => logFailure($, error))
    tickTimer?.cancel()
    tickTimer = $.clock.every(TICK_MS, () => {
      void (async () => {
        const at = await $.clock.now()
        if (stepChunks !== stepChunksSeen) {
          stepChunksSeen = stepChunks
          await note($, { kind: 'step', at })
        }
        for (const [id, count] of agentSteps) {
          if (agentStepsSeen.get(id) === count) continue
          agentStepsSeen.set(id, count)
          agentTracks = noteAgentActivity(agentTracks, id, at)
        }
        await note($, { kind: 'tick', at })
        await publish($)
      })().catch(error => logFailure($, error))
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // After a /clear or a /resume the process goes on under a new id (no session.start): the next publish moves the row.
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      isEnded = true
      if (dir !== null && sessionId !== '') {
        const path = joinPath(dir, fileNameOf(sessionId))
        const record = lastRecord ?? (await recordAt($, await $.clock.now()).catch(() => null))
        if (record !== null) await $.fs.write(path, JSON.stringify({ ...record, ended: true })).catch(() => undefined)
        await removeFile($, path)
      }
    }
    return next(e)
  })

  on('command.run', { command: 'dock' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'Agent Dock', columns: 46 })
    return { text: opened.isPlaced ? 'Agent Dock opened.' : `Agent Dock is open but not shown: ${opened.reason}` }
  })

  on('command.run', { command: 'dock-name' }, async ($, e) => {
    const name = e.args.trim().slice(0, 40)
    nameOverride = name === '' ? null : name
    schedulePublish($)
    return { text: nameOverride === null ? 'Dock name reset.' : `This session shows in the dock as ${nameOverride}.` }
  })

  on('command.run', { command: 'worktree' }, async $ => ({ text: moveToWorktree($) }))

  on('command.run', { command: 'dock-share' }, async ($, e) => {
    // A safety override: only `on` (or nothing) lifts the guard, only `off` restores it, and a typo changes nothing.
    const arg = e.args.trim().toLowerCase()
    if (arg !== '' && arg !== 'on' && arg !== 'off') return { text: 'Usage: /dock-share [on|off]' }
    share = arg !== 'off'
    if (share) {
      ownerName = ''
      endMoveWait()
      await update($, ownerAtom, () => '')
    }
    schedulePublish($)
    return { text: share ? 'This session may now write in the shared copy.' : 'This session is held to its own worktree again.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Counted on every draw, before anything else: whether the band draws tells an open permission dialog (probe 6).
    bandDraws += 1
    openOnFullscreen($, e.viewport)
    const owner = await read($, ownerAtom)
    if (owner === '' || e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box key="agent-dock-band" flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Text color="warning">{`⚠ ${owner} is already working in this copy.`}</Text>
          <Button key="worktree" label="w: move to worktree" hotkey="w" onPress={() => moveToWorktree($)} />
        </Box>
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    openOnFullscreen($, e.viewport)
    const { Box, Button, Text } = $.ui.resolve(e)
    const board = await read($, boardAtom)
    const view = await read($, viewAtom)
    const owner = await read($, ownerAtom)
    const rows = rowsOf(board)
    const groups = groupsOf(rows)
    const width = e.props.bodyColumns
    // The content is built to fit the body's rows, so the spend line stays on screen (spec 5.4).
    const bodyRows = e.props.scroll.bodyRows
    const isDocked = e.props.placement === 'dock'
    const spendLines = spendLinesOf(board.spend, windowsOf(rows.filter(row => row.isLive).map(row => row.record)), width)
    const spendRows = 1 + spendLines.length

    const rowOf = (row: Row) => {
      const look = lookOf(row, board.now, width)
      const line = (
        <Box flexDirection="row" key={`row:${row.record.sessionId}`}>
          <Text color={look.glyphColor} dimColor={look.isDim}>{`${look.glyph} `}</Text>
          <Text bold={look.isBold} inverse={look.isSelf} dimColor={look.isDim} wrap="truncate-end">{`${look.name} `}</Text>
          <Text color={look.glyphColor} bold={look.isBold} dimColor={look.isDim}>{look.statusLabel}</Text>
          <Text dimColor>{`${' '.repeat(Math.max(1, 13 - look.statusLabel.length))}${look.time} `}</Text>
          <Text color={look.meterColor} dimColor={look.isDim}>{`${look.meter} ${look.percent}`}</Text>
          <Text color="error">{look.flag}</Text>
        </Box>
      )
      if (!row.isSelf || owner === '') return line
      return (
        <Box flexDirection="column" key={`self:${row.record.sessionId}`}>
          {line}
          <Text color="warning" wrap="truncate-end">{`⚠ ${owner} owns this copy: w on the band, or /worktree`}</Text>
        </Box>
      )
    }

    const agentLineOf = (look: AgentLook, key: string) => (
      <Box flexDirection="row" key={key}>
        <Text dimColor={look.isDim}>{`   ${look.branch} `}</Text>
        <Text color={look.glyphColor} bold={look.isBold} dimColor={look.isDim}>{look.glyph}</Text>
        <Text bold={look.isBold} dimColor={look.isDim} wrap="truncate-end">{` ${look.description} `}</Text>
        <Text color={look.isTime ? undefined : look.glyphColor} bold={look.isBold} dimColor={look.isTime || look.isDim}>{look.middle}</Text>
        <Text dimColor>{` ${look.tools}`}</Text>
      </Box>
    )

    /** A session's agent lines (spec 5.4): one per agent, or, collapsed, one for them all. */
    const agentLinesOf = (row: Row, isCollapsed: boolean) => {
      const agents = visibleAgentsOf(row.record, board.now)
      if (agents.length === 0) return null
      if (isCollapsed) {
        const all = collapsedAgentsOf(agents)
        return (
          <Box flexDirection="row" key={`agents:${row.record.sessionId}`}>
            <Text dimColor={!row.isLive}>{'   └ '}</Text>
            <Text color={all.glyphColor} dimColor={!row.isLive}>{all.glyph}</Text>
            <Text dimColor={!row.isLive} wrap="truncate-end">{` ${all.text}`}</Text>
          </Box>
        )
      }
      return (
        <Box flexDirection="column" key={`agents:${row.record.sessionId}`}>
          {agents.map((agent, index) =>
            agentLineOf(agentLookOf(agent, board.now, width, { isLast: index === agents.length - 1, isRowLive: row.isLive }), `agent:${row.record.sessionId}:${agent.id}`),
          )}
        </Box>
      )
    }

    const spendBlock = (
      <Box flexDirection="column" key="spend">
        <Text dimColor wrap="truncate-end">{'─'.repeat(Math.max(1, width))}</Text>
        {spendLines.map((line, index) => (
          <Box flexDirection="row" key={`spend:${index}`}>
            {line.map(segment => (
              <Text color={segment.color} dimColor={segment.isDim === true} wrap="truncate-end">
                {segment.text}
              </Text>
            ))}
          </Box>
        ))}
      </Box>
    )

    /** Docked, the rows left over go above the spend line, so it sits on the pane's last rows. */
    const spacerOf = (spare: number) => (isDocked && spare > 0 ? <Box key="spacer" height={spare} /> : null)

    const selected = view.project === null ? undefined : groups.find(group => group.key === view.project)
    if (selected === undefined) {
      const entries = groups.flatMap(group => group.rows)
      const blocks = entries.map(row => {
        const agents = visibleAgentsOf(row.record, board.now).length
        return { lines: row.isSelf && owner !== '' ? 2 : 1, extra: agents, collapsedExtra: agents > 0 ? 1 : 0 }
      })
      // Fixed: the header, every project's button (so each project stays reachable), "No sessions yet." and the spend line.
      const fit = fitOf(blocks, 1 + groups.length + (groups.length === 0 ? 1 : 0) + spendRows, bodyRows)
      const shown = new Set(entries.slice(0, fit.shown).map(row => row.record.sessionId))
      return (
        <Box flexDirection="column">
          <Text bold wrap="truncate-end">{`Agent Dock  ${headerText(countsOf(rows))}`}</Text>
          {groups.length === 0 && <Text dimColor>No sessions yet.</Text>}
          {groups.map(group => (
            <Box flexDirection="column" key={`group:${group.key}`}>
              <Button key={`open:${group.key}`} label={group.label} plain onPress={() => update($, viewAtom, () => ({ project: group.key }))} />
              {group.rows
                .filter(row => shown.has(row.record.sessionId))
                .map(row => (
                  <Box flexDirection="column" key={`entry:${row.record.sessionId}`}>
                    {rowOf(row)}
                    {agentLinesOf(row, fit.isCollapsed)}
                  </Box>
                ))}
            </Box>
          ))}
          {fit.hidden > 0 && <Text dimColor wrap="truncate-end">{`+${fit.hidden} more · Tab to a project`}</Text>}
          {spacerOf(fit.spare)}
          {spendBlock}
        </Box>
      )
    }

    const blocks = selected.rows.map(row => {
      const agents = visibleAgentsOf(row.record, board.now)
      return {
        lines: 1 + (row.isSelf && owner !== '' ? 1 : 0) + detailLinesOf(row.record, board.now).length + agents.length,
        extra: agents.filter(agent => agentDetailOf(agent, board.now) !== null).length,
        collapsedExtra: 0,
      }
    })
    const fit = fitOf(blocks, 1 + spendRows, bodyRows)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Button key="back" label="b: back" hotkey="b" onPress={() => update($, viewAtom, () => ({ project: null }))} />
          <Text bold wrap="truncate-end">{selected.label}</Text>
        </Box>
        {selected.rows.slice(0, fit.shown).map(row => {
          const agents = visibleAgentsOf(row.record, board.now)
          return (
            <Box flexDirection="column" key={`detail:${row.record.sessionId}`}>
              {rowOf(row)}
              {detailLinesOf(row.record, board.now).map(line => (
                <Text dimColor wrap="truncate-end">{`   ${line}`}</Text>
              ))}
              {agents.map((agent, index) => {
                const isLast = index === agents.length - 1
                const second = fit.isCollapsed ? null : agentDetailOf(agent, board.now)
                return (
                  <Box flexDirection="column" key={`pagent:${row.record.sessionId}:${agent.id}`}>
                    {agentLineOf(agentLookOf(agent, board.now, width, { isLast, isRowLive: row.isLive, withType: true }), `pline:${row.record.sessionId}:${agent.id}`)}
                    {second !== null && <Text dimColor wrap="truncate-end">{`   ${isLast ? ' ' : '│'}   ${second}`}</Text>}
                  </Box>
                )
              })}
            </Box>
          )
        })}
        {fit.hidden > 0 && <Text dimColor wrap="truncate-end">{`+${fit.hidden} more`}</Text>}
        {spacerOf(fit.spare)}
        {spendBlock}
      </Box>
    )
  })

  on('prompt.submit', async ($, e, next) => {
    if (firstPrompt === null && e.origin.kind === 'composer') {
      firstPrompt = e.text
      schedulePublish($)
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    await note($, { kind: 'turn-start', at: await $.clock.now() })
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    for await (const chunk of next(e)) {
      stepChunks += 1
      if (agentId !== undefined) agentSteps.set(agentId, (agentSteps.get(agentId) ?? 0) + 1)
      yield chunk
    }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await note($, { kind: 'turn-end', at: await $.clock.now() })
    return next(e)
  })

  // Probe 6: an `ask` on a real call (a query has no tool_use_id) opens a permission dialog, or goes to auto mode's
  // classifier; no classic event reaches a mod to tell which (probes 2, 7). The band does: it is not drawn while a
  // dialog is up, so the call is watched until it ends. AskUserQuestion keeps its own `question` detail.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision === 'ask' && e.tool_use_id !== undefined && e.tool !== 'AskUserQuestion') watchAsk($, e.tool_use_id, e.tool, e.agentId)
    return verdict
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const verdict = guardVerdictOf({ tool: e.tool, input, ownerName, workingCopy: git?.workingCopy ?? null, cwd })
    if (verdict !== null) return { deny: verdict }
    const startAt = await $.clock.now()
    const action = actionText(e.tool, input)
    // A listed agent's call is that agent's: the session's activity, never the main loop's status (spec 5.1, 5.6).
    // A loop the list has not named yet (just spawned, or a Workflow's) still counts its calls, on the main loop as before.
    const agentId = e.agentId
    if (agentId !== undefined) agentTracks = noteAgentTool(agentTracks, agentId, action, startAt)
    // A question to the person is the main loop's `needs-you`, whichever loop asked.
    const isAgentCall = agentId !== undefined && e.tool !== 'AskUserQuestion' && isListed(agentTracks, agentId)
    await note($, isAgentCall ? { kind: 'agent-activity', at: startAt, action } : { kind: 'tool-start', at: startAt, tool: e.tool, action })
    // `next` settles once any dialog was answered and the tool ran: the call is no longer waiting on anyone.
    const ran = await next(e).finally(() => forgetAsk($, e.tool_use_id))
    if ((SHELL_TOOLS as readonly string[]).includes(e.tool)) isGitStale = true
    const endAt = await $.clock.now()
    if (agentId !== undefined) agentTracks = noteAgentActivity(agentTracks, agentId, endAt)
    await note($, isAgentCall ? { kind: 'agent-activity', at: endAt, isError: ran.isError === true } : { kind: 'tool-end', at: endAt, tool: e.tool, isError: ran.isError === true })
    return ran
  }).catch(($, e, next) => (next.called ? next(e) : ownerName !== '' ? { deny: denyReasonOf(ownerName) } : next(e)))
}
