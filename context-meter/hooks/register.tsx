import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Exchange, MeterPhase } from '../types'
import {
  chooseDocPath,
  contextFilesFrom,
  coverageNote,
  dateOf,
  docWithExchanges,
  foldersUp,
  forkPrompt,
  isRuleFile,
  keptExchanges,
  parseForkReply,
  projectRootOf,
  resumePrompt,
  suffixed,
} from './handoff'
import {
  CLAIM_SETTLE_MS,
  DEFAULT_DREAM_EVERY,
  DREAM_MODEL,
  DREAM_SKILL,
  dreamEveryOf,
  dreamFileOf,
  dreamFilePathOf,
  dreamFileText,
  dreamPrompt,
  isClaimLive,
  learnPrompt,
  learnReportPrompt,
  lessonsDreamPrompt,
  quietLineOf,
  resolveSkill,
  skillsOf,
} from './learn'
import type { DreamFile } from './learn'
import { dreamPlanOf, folderNameOf, LESSONS_FILE, LESSONS_LABEL, LESSONS_STAMP, lessonsDueOf, projectLabelOf } from './dreamplan'
import type { LessonsFile, ProjectFolder } from './dreamplan'
import { bandText, barWidthFor, noteOf, thresholdOf, ZONE_COLOR, zoneOf } from './meter'
import { dirOf, isInside, joinPath, normPath } from './paths'

const percentAtom = atom({ plugin: 'context-meter', key: 'percent' } as const, 0)
const thresholdAtom = atom({ plugin: 'context-meter', key: 'threshold' } as const, 50)
const phaseAtom = atom({ plugin: 'context-meter', key: 'phase' } as const, 'none' as MeterPhase)
const reasonAtom = atom({ plugin: 'context-meter', key: 'reason' } as const, '')
const lastDocAtom = atom({ plugin: 'context-meter', key: 'lastDoc' } as const, '')
const exchangesAtom = atom({ plugin: 'context-meter', key: 'exchanges' } as const, [] as Exchange[])

/** How often the meter re-reads the window while a turn runs. */
export const REFRESH_MS = 5_000

/**
 * When the values are written back after a /clear or a /resume typed by hand. `$.state` is reset by
 * the clear (probe 8), which goes on after `session.end`: the first write comes at once, the second
 * after the clear has surely finished.
 */
export const RESTORE_AFTER_MS = [1, 1_000] as const

// Module state. `register` resets every one of these first. The values the band draws are kept here as
// well as in `$.state`, which a /clear resets (probe 8) while the module lives on.
let threshold = 50
let percent = 0
let phase: MeterPhase = 'none'
let reason = ''
let lastDoc = ''
/** The last turns, oldest first, for the handoff doc. Kept in `$.state` too, so a reload keeps them; a /clear starts them over. */
let exchanges: Exchange[] = []
/** The prompt the running turn began with, until its `turn.complete` makes it an exchange. */
let turnPrompt = ''
let isTurnRunning = false
/** Set the moment a handoff is asked for, so a second press in the same instant is ignored. */
let isBusy = false
/** Set when a turn starts while the doc is written: the clear would wipe that turn, so the run stops short of it. */
let hasTurnRunWhileWriting = false
let refreshTimer: { cancel: () => void } | undefined
/** The skills the learning fork runs after a handoff (spec 4.7). */
let learnSkills: string[] = []
/** Handoffs per dream, from every session; 0 is off. */
let dreamEvery = DEFAULT_DREAM_EVERY
/** Set once this conversation's learning fork was asked for, so `r` after a refused clear starts no second one; a /clear starts it over. */
let hasLearned = false
/** The learning fork's id, until its own `turn.complete` brings its report: a fork hands nothing back by itself (spec 4.7). */
let learnAgent: string | undefined
/** Each dream agent this session started, by id, with its project's short name, until its report arrives (spec 4.7). */
const dreamAgents = new Map<string, string>()

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 120)

async function refresh($: EngineInterface): Promise<void> {
  const { context } = await $.session.usage()
  const value = context.percent ?? 0
  percent = value
  await update($, percentAtom, () => value)
}

async function setPhase($: EngineInterface, next: MeterPhase, why = ''): Promise<void> {
  if (next === 'failed' || next === 'done' || next === 'none') isBusy = false
  phase = next
  reason = why
  await update($, phaseAtom, () => next)
  await update($, reasonAtom, () => why)
}

async function setLastDoc($: EngineInterface, path: string): Promise<void> {
  lastDoc = path
  await update($, lastDocAtom, () => path)
}

async function setExchanges($: EngineInterface, next: Exchange[]): Promise<void> {
  exchanges = next
  await update($, exchangesAtom, () => next)
}

/**
 * Writes every value back from the module, after a /clear reset `$.state` (probe 8). Each write takes the
 * module's value as it lands (`update` retries on a missed version), so a phase set meanwhile is never undone.
 */
async function restoreState($: EngineInterface): Promise<void> {
  await update($, thresholdAtom, () => threshold)
  await update($, percentAtom, () => percent)
  await update($, phaseAtom, () => phase)
  await update($, reasonAtom, () => reason)
  await update($, lastDocAtom, () => lastDoc)
}

/** The git top-level of `cwd`, or null outside a repository. */
async function gitTopOf($: EngineInterface, cwd: string): Promise<string | null> {
  const run = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 10_000 }).catch(() => null)
  return run !== null && run.exitCode === 0 && run.stdout.trim() !== '' ? normPath(run.stdout.trim()) : null
}

/** Where `path` really leads: its own real path, or that of its nearest existing ancestor. */
async function realAncestorOf($: EngineInterface, path: string): Promise<string | null> {
  let folder = normPath(path)
  for (;;) {
    const stat = await $.fs.stat(folder, { resolve: true }).catch(() => null)
    if (stat?.realPath !== undefined) return normPath(stat.realPath)
    const parent = dirOf(folder)
    if (parent === folder || parent === '') return null
    folder = parent
  }
}

/** Every name `$.command.list()` lists, which is how the engine says a skill is installed. */
async function listedNames($: EngineInterface): Promise<Set<string>> {
  return new Set((await $.command.list()).map(command => command.name))
}

/**
 * Starts the learning fork (spec 4.7): the skills in `learnSkills` over this conversation, which the fork
 * inherits, so it must start before the clear. Once per conversation. It never fails the handoff.
 */
async function startLearning($: EngineInterface, docPath: string): Promise<void> {
  if (hasLearned || learnSkills.length === 0) return
  hasLearned = true
  try {
    const listed = await listedNames($)
    const resolved = learnSkills.map(name => ({ name, skill: resolveSkill(name, listed) }))
    // Two names can resolve to one skill (`x` and `learning-loop:x`): it runs once, in first-seen order.
    const skills = [...new Set(resolved.flatMap(({ skill }) => (skill === undefined ? [] : [skill])))]
    const missing = resolved.filter(({ skill }) => skill === undefined).map(({ name }) => name)
    if (missing.length > 0) $.ui.log(`context-meter: not installed, so not run after the handoff: ${missing.join(', ')}`)
    if (skills.length === 0) return
    // The fork needs this conversation's id to read its transcripts: the clear gives the next one a new id.
    const sessionId = await $.session.id()
    const spawned = await $.agent.spawn({ prompt: learnPrompt(skills, docPath, sessionId), description: `learn: ${skills.join(', ')}`, subagentType: 'fork' })
    if (spawned.deny !== undefined) $.ui.log(`context-meter: the learning fork was refused: ${spawned.deny}`)
    else learnAgent = spawned.agentId
  } catch (error) {
    $.ui.log(`context-meter: the learning fork did not start: ${messageOf(error)}`)
  }
}

/** The learning fork's report, as a prompt the session runs once idle; a fork that ended with no report is one line. */
async function passLearnReport($: EngineInterface, report: string): Promise<void> {
  const text = learnReportPrompt(report)
  if (text === undefined) return void $.ui.log('context-meter: the learning fork ended with no report')
  await $.prompt.submit({ text })
}

/** The home folder, or null when the environment names none. */
async function homeOf($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  return home === undefined || home === '' ? null : normPath(home)
}

/** `<config>`: CLAUDE_CONFIG_DIR when it is set, else `<home>/.claude`. */
async function configDirOf($: EngineInterface, home: string): Promise<string> {
  const config = await $.env.get('CLAUDE_CONFIG_DIR')
  return config !== undefined && config !== '' ? normPath(config) : joinPath(home, '.claude')
}

/** The shared lessons file in `configDir`, with its stamp's text when there is one; undefined when there is no file or `configDir` cannot be read. */
async function lessonsFileOf($: EngineInterface, configDir: string): Promise<LessonsFile | undefined> {
  const entries = await $.fs.list(configDir).catch(() => [])
  const file = entries.find(entry => entry.kind === 'file' && entry.name === LESSONS_FILE)
  if (file === undefined) return undefined
  const lessons: LessonsFile = { path: joinPath(configDir, LESSONS_FILE), mtimeMs: file.mtimeMs }
  if (entries.some(entry => entry.kind === 'file' && entry.name === LESSONS_STAMP)) {
    lessons.stamp = String(await $.fs.read(joinPath(configDir, LESSONS_STAMP)).catch(() => ''))
  }
  return lessons
}

/**
 * Every folder under `projectsDir`, read for the plan: names, `memory/`, `.last-dream` and transcript times; a folder
 * that cannot be read is left out. Rejects when `projectsDir` itself cannot be read.
 */
async function projectFoldersOf($: EngineInterface, projectsDir: string): Promise<ProjectFolder[]> {
  const entries = await $.fs.list(projectsDir)
  const folders = await Promise.all(
    entries
      .filter(entry => entry.kind === 'dir')
      .map(async (entry): Promise<ProjectFolder | null> => {
        const path = joinPath(projectsDir, entry.name)
        const inside = await $.fs.list(path).catch(() => null)
        if (inside === null) return null
        const hasMemory = inside.some(item => item.kind === 'dir' && item.name === 'memory')
        const memory = hasMemory ? await $.fs.list(joinPath(path, 'memory')).catch(() => []) : []
        const hasLastDream = memory.some(item => item.kind === 'file' && item.name === '.last-dream')
        const folder: ProjectFolder = {
          name: entry.name,
          path,
          hasMemory,
          memoryFiles: memory.filter(item => item.kind === 'file' && /\.md$/i.test(item.name) && item.name.toLowerCase() !== 'memory.md').length,
          newestTranscriptMs: Math.max(0, ...inside.filter(item => item.kind === 'file' && /\.jsonl$/i.test(item.name)).map(item => item.mtimeMs)),
        }
        if (hasLastDream) folder.lastDream = String(await $.fs.read(joinPath(path, 'memory', '.last-dream')).catch(() => ''))
        return folder
      }),
  )
  return folders.filter((folder): folder is ProjectFolder => folder !== null)
}

const readDream = async ($: EngineInterface, path: string): Promise<DreamFile> =>
  dreamFileOf(String(await $.fs.read(path).catch(() => '')))

/** Reads the dream file afresh, changes it, and writes it back: every session on the machine writes it. */
async function changeDream($: EngineInterface, path: string, change: (file: DreamFile) => DreamFile): Promise<DreamFile> {
  const changed = change(await readDream($, path))
  await $.fs.write(path, dreamFileText(changed))
  return changed
}

/**
 * Counts a finished handoff toward the dream and, at `dreamEvery`, starts it (spec 4.7). A claim written,
 * then read back after CLAIM_SETTLE_MS, lets one session of several handing off at once start it; it stays
 * as a lease for CLAIM_LEASE_MS. It starts one agent per project with something new, and one lessons agent when the
 * shared lessons file changed since its stamp (lessons design 3.7). A dream that started one agent or more, or found nothing new, takes its handoffs off the count at once: one that fails
 * loses nothing, since each project's own `.last-dream`, and the lessons stamp, move only when the skill finishes.
 * Never throws.
 */
async function countHandoff($: EngineInterface): Promise<void> {
  if (dreamEvery === 0) return
  try {
    const home = await homeOf($)
    if (home === null) return
    const path = dreamFilePathOf(home)
    const counted = await changeDream($, path, file => ({ ...file, handoffs: file.handoffs + 1 }))
    const now = await $.clock.now()
    if (counted.handoffs < dreamEvery || isClaimLive(counted.claim, now)) return
    const dreamSkill = resolveSkill(DREAM_SKILL, await listedNames($))
    if (dreamSkill === undefined) {
      $.ui.log(`context-meter: ${counted.handoffs} handoffs since the last dream, but no ${DREAM_SKILL} skill is installed; the count starts over`)
      await changeDream($, path, () => ({ handoffs: 0 }))
      return
    }
    const token = `${await $.session.id()}@${now}`
    await changeDream($, path, file => ({ handoffs: file.handoffs, claim: { token, at: now, handoffs: file.handoffs } }))
    await $.clock.sleep(CLAIM_SETTLE_MS)
    const claim = (await readDream($, path)).claim
    if (claim === undefined || claim.token !== token) return
    // Handoffs made since the claim, from other sessions, still count toward the next one.
    const settle = (): Promise<DreamFile> => changeDream($, path, file => ({ handoffs: Math.max(0, file.handoffs - claim.handoffs), claim }))
    const configDir = await configDirOf($, home)
    const projectsDir = joinPath(configDir, 'projects')
    let folders: ProjectFolder[]
    try {
      folders = await projectFoldersOf($, projectsDir)
    } catch (error) {
      // As when nothing is new (spec 4.7), but said apart from it, so a folder the mod cannot read does not pass for a quiet week.
      await settle()
      $.ui.log(`context-meter: ${claim.handoffs} handoffs since the last dream, but ${projectsDir} could not be read: ${messageOf(error)}`)
      return
    }
    const homeName = folderNameOf(home)
    const plan = dreamPlanOf(folders, now, homeName)
    const lessons = await lessonsFileOf($, configDir)
    const jobs = plan.map(group => ({
      label: projectLabelOf(group.owner.name, homeName),
      prompt: dreamPrompt(dreamSkill, claim.handoffs, group.owner.path, group.members.map(member => member.path)),
    }))
    // The lessons agent comes on top of the project agents, which MAX_DREAM_AGENTS still caps (lessons design 3.7).
    if (lessons !== undefined && lessonsDueOf(lessons, now)) jobs.push({ label: LESSONS_LABEL, prompt: lessonsDreamPrompt(dreamSkill, claim.handoffs, lessons.path) })
    if (jobs.length === 0) {
      await settle()
      $.ui.log(`context-meter: ${claim.handoffs} handoffs since the last dream, but no project has anything new to dream`)
      return
    }
    const started: string[] = []
    for (const job of jobs) {
      // A spawn that throws is taken as refused, so the agents already started still count.
      const spawned = await $.agent
        .spawn({ prompt: job.prompt, description: `dream: ${job.label}`, subagentType: 'general-purpose', model: DREAM_MODEL })
        .catch((error: unknown) => ({ deny: messageOf(error) }))
      if (spawned.deny !== undefined) {
        $.ui.log(`context-meter: the dream of ${job.label} did not start: ${spawned.deny}`)
        continue
      }
      if (spawned.agentId !== undefined) dreamAgents.set(spawned.agentId, job.label)
      started.push(job.label)
    }
    if (started.length === 0) {
      await changeDream($, path, file => ({ handoffs: file.handoffs }))
      return
    }
    await settle()
    const running = started.length === 1 ? 'a dream agent is' : `${started.length} dream agents are`
    $.ui.log(`context-meter: ${claim.handoffs} handoffs since the last dream, so ${running} running in the background: ${started.join(', ')}`)
  } catch (error) {
    $.ui.log(`context-meter: the dream did not start: ${messageOf(error)}`)
  }
}

/** Writes the handoff doc, clears, and submits the resume prompt. Every failure stops before the clear. */
async function runHandoff($: EngineInterface): Promise<void> {
  let saved = ''
  let contextFiles: string[] = []
  const lastExchanges = exchanges

  try {
    const cwd = normPath(await $.session.cwd())
    const repoRoot = (await gitTopOf($, cwd)) ?? cwd
    const listings = await Promise.all(
      foldersUp(cwd, repoRoot).map(async folder => ({
        folder,
        names: (await $.fs.list(folder).catch(() => [])).filter(entry => entry.kind === 'file').map(entry => entry.name),
      })),
    )
    contextFiles = contextFilesFrom(listings)
    const rules = await Promise.all(
      contextFiles.filter(isRuleFile).map(async path => ({ path, text: String(await $.fs.read(path).catch(() => '')) })),
    )
    const projectRoot = projectRootOf(contextFiles, repoRoot)
    const date = dateOf(await $.clock.now())

    const reply = await $.model.fork({
      prompt: forkPrompt({ date, repoRoot, projectRoot, rules, appendsExchanges: lastExchanges.length > 0 }),
    })
    if (!reply.isAnswered) return await setPhase($, 'failed', reply.reason)
    const parsed = parseForkReply(reply.text)
    if (parsed === null) return await setPhase($, 'failed', 'bad reply')

    let base = chooseDocPath({ proposed: parsed.path, repoRoot, projectRoot, date, topic: parsed.topic })
    const realRoot = await realAncestorOf($, repoRoot)
    const realFolder = await realAncestorOf($, dirOf(base))
    if (realRoot === null || realFolder === null || !isInside(realFolder, realRoot)) {
      base = chooseDocPath({ repoRoot, projectRoot, date, topic: parsed.topic })
    }
    let path = base
    for (let n = 2; await $.fs.exists(path); n += 1) path = suffixed(base, n)
    // A fork whose view stops before the last turn writes stale state; say so at the top (tracker #67).
    const note = coverageNote(lastExchanges, parsed.lastPrompt, await $.session.id())
    const doc = docWithExchanges(parsed.markdown, lastExchanges, note)
    await $.fs.write(path, doc)
    if (String(await $.fs.read(path)) !== doc) return await setPhase($, 'failed', 'write not confirmed')
    saved = path
    await setLastDoc($, path)
  } catch (error) {
    return await setPhase($, 'failed', messageOf(error))
  }

  // A turn that ran meanwhile is not in the doc, and the clear would wipe it: keep the doc, offer r.
  if (hasTurnRunWhileWriting) return await setPhase($, 'failed', `a turn ran while writing; doc saved at ${saved}`)

  await startLearning($, saved)
  try {
    await $.command.run({ command: 'clear' })
  } catch {
    return await setPhase($, 'failed', `clear refused; doc saved at ${saved}`)
  }

  // The cleared conversation's turns are in the doc now; the next doc starts from the resume turn.
  hasLearned = false
  turnPrompt = ''
  await setExchanges($, []).catch(() => undefined)
  await restoreState($).catch(() => undefined)
  await refresh($).catch(() => undefined)
  try {
    await $.prompt.submit({ text: resumePrompt(saved, contextFiles, lastExchanges.length > 0), asUser: true })
  } catch (error) {
    return await setPhase($, 'failed', `resume prompt refused (${messageOf(error)}); doc saved at ${saved}`)
  }
  await setPhase($, 'done')
  await countHandoff($)
}

/** Runs the handoff from a timer: never inside the hook that asked for it. */
function start($: EngineInterface): void {
  hasTurnRunWhileWriting = false
  $.clock.after(1, () => {
    void runHandoff($)
  })
}

async function trigger($: EngineInterface): Promise<string> {
  if (isBusy) return 'A handoff is already under way.'
  isBusy = true
  if (isTurnRunning) {
    await setPhase($, 'queued')
    return 'Handoff queued: it starts when this turn ends.'
  }
  await setPhase($, 'writing')
  start($)
  return 'Handoff started.'
}

export const register: Register = (on, options) => {
  threshold = thresholdOf(options.threshold)
  percent = 0
  phase = 'none'
  reason = ''
  lastDoc = ''
  exchanges = []
  turnPrompt = ''
  isTurnRunning = false
  isBusy = false
  hasTurnRunWhileWriting = false
  refreshTimer = undefined
  learnSkills = skillsOf(options.learnSkills)
  dreamEvery = dreamEveryOf(options.dreamEvery)
  hasLearned = false
  learnAgent = undefined
  dreamAgents.clear()

  on('session.start', async ($, e, next) => {
    // A fresh load (the first, or a reload or worker respawn) starts the module clean, while `$.state` keeps
    // what the last load wrote: take it back into the module, so a later /clear writes back the right values.
    percent = await read($, percentAtom)
    phase = await read($, phaseAtom)
    reason = await read($, reasonAtom)
    lastDoc = await read($, lastDocAtom)
    exchanges = await read($, exchangesAtom)
    await update($, thresholdAtom, () => threshold)
    // A handoff the last load was running or had queued died with it (its timers and its run do not survive).
    if ((phase === 'writing' || phase === 'queued') && !isBusy) await setPhase($, 'failed', 'interrupted by a reload')
    await $.command.register({
      name: 'handoff',
      description: 'Write a handoff doc, clear, and continue in a fresh context',
      immediate: true,
    })
    await refresh($).catch(() => undefined)
    refreshTimer?.cancel()
    refreshTimer = $.clock.every(REFRESH_MS, () => {
      if (isTurnRunning) void refresh($).catch(() => undefined)
    })
    return next(e)
  })

  // After a /clear or a /resume the process goes on under a new id with `$.state` reset (probe 8): write it back.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      // The turns belong to the conversation that ended; `$.state` was reset with it.
      exchanges = []
      turnPrompt = ''
      hasLearned = false
      for (const ms of RESTORE_AFTER_MS) {
        $.clock.after(ms, () => {
          void restoreState($)
            .then(() => refresh($))
            .catch(() => undefined)
        })
      }
    }
    return next(e)
  })

  on('command.run', { command: 'handoff' }, async $ => ({ text: await trigger($) }))

  // A dream agent's report: one line for the person, and no turn for the model (spec 4.7). A plugin's
  // agent reports as a peer agent-message (probe 16); a task notification is read as one, by its own tags.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'peer' && e.origin.kind !== 'task-notification') return next(e)
    const quiet = quietLineOf(e.text, dreamAgents, e.origin.kind)
    if (quiet === undefined) return next(e)
    dreamAgents.delete(quiet.id)
    return { drop: quiet.line }
  })

  // Every turn.start is the main agent's (a subagent's run raises none).
  on('turn.start', async ($, e, next) => {
    isTurnRunning = true
    turnPrompt = e.text
    if (phase === 'writing') hasTurnRunWhileWriting = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      // The learning fork's answer is its report, and no one else receives it: pass it to the session (spec 4.7).
      if (e.agentId === learnAgent) {
        learnAgent = undefined
        await passLearnReport($, e.answer).catch(() => undefined)
      }
      return next(e)
    }
    isTurnRunning = false
    // Recorded before a queued handoff starts below, so the doc holds the reply this turn ended with.
    await setExchanges($, keptExchanges(exchanges, turnPrompt, e.answer)).catch(() => undefined)
    turnPrompt = ''
    await refresh($).catch(() => undefined)
    if (phase === 'queued') {
      await setPhase($, 'writing')
      start($)
    } else if (phase === 'done') {
      await setPhase($, 'none')
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const shownPercent = await read($, percentAtom)
    const shownPhase = await read($, phaseAtom)
    const zone = zoneOf(shownPercent, threshold)
    const note = noteOf(zone, shownPhase, await read($, reasonAtom), await read($, lastDocAtom))
    const canHandoff = zone !== 'calm' && (shownPhase === 'none' || shownPhase === 'done')
    const below = await next(e)

    return (
      <Box key="context-meter" flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Text color={shownPhase === 'failed' ? 'error' : ZONE_COLOR[zone]} wrap="truncate-end">
            {bandText(shownPercent, threshold, barWidthFor(e.props.bodyColumns), note)}
          </Text>
          {canHandoff && <Button key="handoff" label="h: handoff" hotkey="h" onPress={() => trigger($)} />}
          {shownPhase === 'failed' && <Button key="retry" label="r: retry" hotkey="r" onPress={() => trigger($)} />}
        </Box>
        {below}
      </Box>
    )
  })
}
