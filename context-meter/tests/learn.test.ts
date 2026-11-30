import { describe, expect, mock, test } from 'claude-code/testing'

import {
  CLAIM_LEASE_MS,
  CLAIM_SETTLE_MS,
  dreamEveryOf,
  dreamFileOf,
  dreamFilePathOf,
  dreamPrompt,
  isClaimLive,
  learnPrompt,
  learnReportPrompt,
  lessonsDreamPrompt,
  quietLineOf,
  REPORT_LINE_LIMIT,
  resolveSkill,
  skillsOf,
} from '../hooks/learn'
import { LESSONS_LABEL } from '../hooks/dreamplan'
import { pathKey } from '../hooks/paths'
import { cmd, DREAM_FILE, HOME, meterWorld, PROJECTS, REPO, SESSION, turnDone } from './fixtures'
import type { MeterWorld } from './fixtures'

const NOON = Date.UTC(2026, 9, 7, 15)
const DOC = `${REPO}/handoffs/HANDOFF-2026-10-07-build-band.md`
const FILES = { [`${REPO}/CLAUDE.md`]: '# repo rules' }

const dreamOf = (world: MeterWorld): unknown => {
  const file = world.files.get(pathKey(DREAM_FILE))
  return file === undefined ? undefined : JSON.parse(file.text)
}
const dreamText = (value: unknown): Record<string, string> => ({ [DREAM_FILE]: JSON.stringify(value) })

describe('the options', () => {
  test('skills: commas or spaces, slashes dropped, each once; unset is skillhub-log; empty is none', () => {
    expect(skillsOf(undefined)).toEqual(['skillhub-log'])
    expect(skillsOf('')).toEqual([])
    expect(skillsOf(' /dream, skillhub-log  dream ')).toEqual(['dream', 'skillhub-log'])
  })

  test('dream every: a whole number from 0 to 100, else 5', () => {
    expect(dreamEveryOf(undefined)).toBe(5)
    expect(dreamEveryOf(0)).toBe(0)
    expect(dreamEveryOf('7')).toBe(7)
    expect(dreamEveryOf(2.6)).toBe(3)
    expect(dreamEveryOf(-3)).toBe(0)
    expect(dreamEveryOf(500)).toBe(100)
    expect(dreamEveryOf('lots')).toBe(5)
  })
})

describe('resolving a skill by name', () => {
  test('a listed name is used as given', () => expect(resolveSkill('skillhub-log', new Set(['skillhub-log', 'learning-loop:skillhub-log']))).toBe('skillhub-log'))
  test('falls back to the plugin name', () => expect(resolveSkill('dream', new Set(['learning-loop:dream']))).toBe('learning-loop:dream'))
  test('a name with a colon is used as written', () => {
    expect(resolveSkill('learning-loop:skillhub-log', new Set(['learning-loop:skillhub-log']))).toBe('learning-loop:skillhub-log')
    expect(resolveSkill('other:thing', new Set(['learning-loop:other:thing']))).toBeUndefined()
  })
  test('neither listed', () => expect(resolveSkill('skillhub-log', new Set(['dream']))).toBeUndefined())
})

describe('the dream file', () => {
  test('lives under the home folder', () => {
    expect(dreamFilePathOf('C:\\Users\\X')).toBe(DREAM_FILE)
  })

  test('text that does not parse, or a bad claim, reads as nothing counted or claimed', () => {
    expect(dreamFileOf('')).toEqual({ handoffs: 0 })
    expect(dreamFileOf('{not json')).toEqual({ handoffs: 0 })
    expect(dreamFileOf('{"handoffs": -2}')).toEqual({ handoffs: 0 })
    expect(dreamFileOf('{"handoffs": 3, "claim": {"token": 1}}')).toEqual({ handoffs: 3 })
    expect(dreamFileOf('{"handoffs": 3, "claim": {"token": "s@1", "at": 1, "handoffs": 3}}')).toEqual({
      handoffs: 3,
      claim: { token: 's@1', at: 1, handoffs: 3 },
    })
  })

  test('a claim stands for 2 hours', () => {
    const claim = { token: 's@0', at: 0, handoffs: 5 }
    expect(isClaimLive(undefined, 0)).toBe(false)
    expect(isClaimLive(claim, CLAIM_LEASE_MS - 1)).toBe(true)
    expect(isClaimLive(claim, CLAIM_LEASE_MS)).toBe(false)
  })
})

describe('the prompts', () => {
  test("the fork's: the skills over this conversation, the doc, the session id, nothing else, no waiting", () => {
    const prompt = learnPrompt(['skillhub-log'], DOC, 'session-1')
    expect(prompt).toContain('run the skill `skillhub-log` with the Skill tool')
    expect(prompt).toContain(DOC)
    expect(prompt).toContain("This conversation's session id is `session-1`")
    expect(prompt).toContain("Do not continue the conversation's work.")
    expect(prompt).toContain('do not wait for an answer')
    expect(learnPrompt(['skillhub-log', 'retro'], DOC, 'session-1')).toContain('these skills, in order: `skillhub-log`, then `retro`')
  })

  test("the fork's report, passed on: the fork's words, told in a few lines, and what waits on the person brought up", () => {
    const prompt = learnReportPrompt('  Filed #1 against `x`.\n')
    expect(prompt).toContain("in its own words, not the person's")
    expect(prompt).toContain('Tell the person in at most 3 lines what it filed and which lessons it wrote.')
    expect(prompt).toContain('If the report says something waits on the person')
    expect(prompt).toContain('and wait for their answer. Otherwise this turn is for that alone.')
    expect(prompt?.endsWith('\n\nFiled #1 against `x`.')).toBe(true)
    expect(learnReportPrompt(' \n')).toBeUndefined()
  })

  test("a dream agent's: the dream skill over one project and its members, unattended, a summary first", () => {
    expect(dreamPrompt('learning-loop:dream', 5, 'C:/p', [])).toContain('Run the `learning-loop:dream` skill')
    const prompt = dreamPrompt('dream', 5, 'C:/P/C--Users-X-work', ['C:/P/C--Users-X-work-apps-web'])
    expect(prompt).toContain('after 5 handoffs, one agent per project')
    expect(prompt).toContain('Run the `dream` skill with the Skill tool, with these args: "C:/P/C--Users-X-work" "C:/P/C--Users-X-work-apps-web"')
    expect(prompt).toContain('Do not wait for a confirmation')
    expect(prompt).toContain('Its first line is a one-line summary: `<n> added, <n> updated, <n> merged, <n> removed`.')
  })

  test("the lessons agent's: the dream skill over the shared file, unattended, a summary first", () => {
    expect(lessonsDreamPrompt('learning-loop:dream', 5, 'C:/l.md')).toContain('Run the `learning-loop:dream` skill')
    const prompt = lessonsDreamPrompt('dream', 5, 'C:/Users/X/.claude/lessons.md')
    expect(prompt).toContain('after 5 handoffs')
    expect(prompt).toContain('Run the `dream` skill with the Skill tool, with this arg: "C:/Users/X/.claude/lessons.md"')
    expect(prompt).toContain('Do not wait for a confirmation')
    expect(prompt).toContain('Its first line is a one-line summary: `<n> added, <n> updated, <n> merged, <n> removed`.')
  })
})

describe('after every handoff: the learning fork (spec 4.7)', () => {
  test('one fork runs the installed skills over the conversation, before the clear', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toHaveLength(1)
    expect(world.spawns[0]?.subagentType).toBe('fork')
    expect(world.spawns[0]?.prompt).toBe(learnPrompt(['skillhub-log'], DOC, 'session-1'))
    expect(world.log.indexOf('spawn fork')).toBeLessThan(world.log.indexOf('command clear'))
    expect(world.submitted).toHaveLength(1)
  })

  test('a skill that is not installed is skipped and named in one line', { options: { learnSkills: 'skillhub-log, retro' } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: ['skillhub-log'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns[0]?.prompt).toBe(learnPrompt(['skillhub-log'], DOC, 'session-1'))
    expect(world.notes).toEqual(['context-meter: not installed, so not run after the handoff: retro'])
  })

  test('skills listed only under the learning-loop prefix run by that name, with no "not installed" line', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: ['learning-loop:skillhub-log', 'learning-loop:dream'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toHaveLength(1)
    expect(world.spawns[0]?.prompt).toContain('`learning-loop:skillhub-log`')
    expect(world.spawns[0]?.prompt).toBe(learnPrompt(['learning-loop:skillhub-log'], DOC, 'session-1'))
    expect(world.spawns[0]?.description).toBe('learn: learning-loop:skillhub-log')
    expect(world.notes).toEqual([])
  })

  test('a skill named twice that resolves to one name runs once; the log names none', { options: { learnSkills: 'skillhub-log, learning-loop:skillhub-log' } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: ['learning-loop:skillhub-log'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toHaveLength(1)
    expect(world.spawns[0]?.prompt).toBe(learnPrompt(['learning-loop:skillhub-log'], DOC, 'session-1'))
    expect(world.spawns[0]?.prompt.split('`learning-loop:skillhub-log`')).toHaveLength(2)
    expect(world.notes).toEqual([])
  })

  test('a plugin skill named outright runs by that name, with no "not installed" line', { options: { learnSkills: 'learning-loop:skillhub-log' } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: ['learning-loop:skillhub-log'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toHaveLength(1)
    expect(world.spawns[0]?.prompt).toContain('`learning-loop:skillhub-log`')
    expect(world.notes).toEqual([])
  })

  test('a personal skill and the plugin copy both listed: one fork, run by the bare name', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: ['skillhub-log', 'learning-loop:skillhub-log'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toHaveLength(1)
    expect(world.spawns[0]?.prompt).toContain('`skillhub-log`')
    expect(world.spawns[0]?.prompt).not.toContain('learning-loop:skillhub-log')
  })

  test('with none of them installed, no fork starts, and the handoff goes on', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, listed: [] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toEqual([])
    expect(world.notes).toEqual(['context-meter: not installed, so not run after the handoff: skillhub-log'])
    expect(world.commands).toEqual(['clear'])
  })

  test('an empty option starts nothing and says nothing', { options: { learnSkills: '' } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.spawns).toEqual([])
    expect(world.notes).toEqual([])
  })

  test('a refused spawn is one line, and the handoff goes on', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    world.denySpawn = () => 'forks are off'
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(world.notes).toEqual(['context-meter: the learning fork was refused: forks are off'])
    expect(world.commands).toEqual(['clear'])
    expect(world.submitted).toHaveLength(1)
  })

  test('one fork per conversation: r after a refused clear starts none; the next conversation gets its own', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, clearFails: true })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)
    expect(world.spawns).toHaveLength(1)
    expect(world.submitted).toEqual([])

    world.clearFails = false
    await $.command.run(cmd('handoff'))
    await clock.advance(1)
    expect(world.spawns).toHaveLength(1)
    expect(world.submitted).toHaveLength(1)

    await $.turn.start({ text: '', turnId: 'resume' })
    await $.turn.complete(turnDone('resume', 'status'))
    await $.command.run(cmd('handoff'))
    await clock.advance(1)
    expect(world.spawns).toHaveLength(2)
  })

  // The fork's own report is passed on by its id, which the kit's spawn never answers (it answers `{ model: 'inherit' }`):
  // the live check covers that path (7.3). Here, another agent's answer passes nothing on.
  test("another agent's answer, after a handoff, is not passed to the session", async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    await $.turn.complete({ answer: 'not mine', durationMs: 1, isAborted: false, turnId: 'other', reason: 'answer', agentId: 'agent-9' })
    expect(world.submitted).toHaveLength(1)
    expect(world.notes).toEqual([])
  })

  test('a /clear typed by hand starts a new conversation, which gets its own fork', { options: { learnSkills: 'skillhub-log' } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES, clearFails: true })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)
    expect(world.spawns).toHaveLength(1)

    await $.session.end({ sessionId: 'before', reason: 'clear', resume: {} } as never)
    await clock.advance(1_000)
    world.clearFails = false
    await $.command.run(cmd('handoff'))
    await clock.advance(1)
    expect(world.spawns).toHaveLength(2)
  })
})

describe('every Nth handoff: one dream agent per project (spec 4.7)', () => {
  const DAY = 24 * 60 * 60 * 1_000
  const HOUR = 60 * 60 * 1_000
  const WORK = `${PROJECTS}/C--Users-X-work`
  const WORK_WEB = `${PROJECTS}/C--Users-X-work-apps-web`
  const DOCS = `${PROJECTS}/C--Users-X-docs`
  const PROJECT_FILES: Record<string, string> = {
    [`${WORK}/memory/MEMORY.md`]: '- [Fact](fact.md) — a fact',
    [`${WORK}/memory/fact.md`]: '---\nname: fact\n---\nA fact.',
    [`${WORK}/s1.jsonl`]: '{}',
    [`${WORK_WEB}/s2.jsonl`]: '{}',
    [`${DOCS}/memory/MEMORY.md`]: '- [Note](note.md) — a note',
    [`${DOCS}/memory/note.md`]: '---\nname: note\n---\nA note.',
    [`${DOCS}/s3.jsonl`]: '{}',
  }
  const NEW = { [`${WORK}/s1.jsonl`]: NOON - 30 * DAY, [`${WORK_WEB}/s2.jsonl`]: NOON - HOUR, [`${DOCS}/s3.jsonl`]: NOON - 2 * HOUR }
  const OLD = { [`${WORK}/s1.jsonl`]: NOON - 30 * DAY, [`${WORK_WEB}/s2.jsonl`]: NOON - 30 * DAY, [`${DOCS}/s3.jsonl`]: NOON - 30 * DAY }
  const OURS = { token: `session-1@${NOON + 1}`, at: NOON + 1, handoffs: 5 }
  const filesWith = (dream: unknown): Record<string, string> => ({ ...FILES, ...PROJECT_FILES, ...dreamText(dream) })

  test('the 5th handoff claims the run, starts one Sonnet agent per project with something new, and takes 5 off the count', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    expect(dreamOf(world)).toEqual({ handoffs: 5, claim: OURS })
    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])

    await clock.advance(CLAIM_SETTLE_MS)
    expect(world.spawns.slice(1)).toEqual([
      { prompt: dreamPrompt('dream', 5, WORK, [WORK_WEB]), description: 'dream: work', subagentType: 'general-purpose', model: 'sonnet' },
      { prompt: dreamPrompt('dream', 5, DOCS, []), description: 'dream: docs', subagentType: 'general-purpose', model: 'sonnet' },
    ])
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
    expect(world.notes).toEqual(['context-meter: 5 handoffs since the last dream, so 2 dream agents are running in the background: work, docs'])
  })

  test('handoffs other sessions made during the claim still count toward the next dream', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    world.files.set(pathKey(DREAM_FILE), { path: DREAM_FILE, text: JSON.stringify({ handoffs: 7, claim: OURS }) })
    await clock.advance(CLAIM_SETTLE_MS)
    expect(dreamOf(world)).toEqual({ handoffs: 2, claim: OURS })
  })

  test('nothing new in any project: one line, and the count drops as after a dream', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: OLD, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
    expect(world.notes).toEqual(['context-meter: 5 handoffs since the last dream, but no project has anything new to dream'])
  })

  test('one refused among several: one line naming it, and the others start', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    world.denySpawn = spawn => (spawn.description === 'dream: work' ? 'busy' : undefined)
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.notes).toEqual([
      'context-meter: the dream of work did not start: busy',
      'context-meter: 5 handoffs since the last dream, so a dream agent is running in the background: docs',
    ])
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
  })

  test('a spawn that throws is one line naming its project, as a refusal is, and the others start', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    world.throwSpawn = spawn => (spawn.description === 'dream: work' ? 'spawn failed' : undefined)
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    // The kit skips a hook that throws and rejects with its own error, so only the line's start is the plugin's.
    expect(world.notes).toHaveLength(2)
    expect(world.notes[0]?.startsWith('context-meter: the dream of work did not start: ')).toBe(true)
    expect(world.notes[1]).toBe('context-meter: 5 handoffs since the last dream, so a dream agent is running in the background: docs')
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
  })

  test('projects/ that cannot be read: one line naming it and the error, and the count drops as after a dream', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    world.unreadable = [PROJECTS]
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
    // The error after the colon is the kit's own (it skips a hook that throws).
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]?.startsWith(`context-meter: 5 handoffs since the last dream, but ${PROJECTS} could not be read: `)).toBe(true)
  })

  test('every spawn throws: as when every one is refused, the claim is lifted and the count kept', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME, listed: ['dream'] })
    world.throwSpawn = () => 'spawn failed'
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 5 })
    expect(world.notes.slice(1).map(note => note.slice(0, note.indexOf(' did not start: ')))).toEqual([
      'context-meter: the dream of work',
      'context-meter: the dream of docs',
    ])
  })

  test('every spawn refused: the claim is lifted and the count kept, and the next handoff starts them', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME, listed: ['dream'] })
    world.denySpawn = () => 'agents are off'
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 5 })
    expect(world.notes).toEqual([
      'context-meter: not installed, so not run after the handoff: skillhub-log',
      'context-meter: the dream of work did not start: agents are off',
      'context-meter: the dream of docs did not start: agents are off',
    ])

    world.denySpawn = () => undefined
    await $.turn.start({ text: '', turnId: 'resume' })
    await $.turn.complete(turnDone('resume', 'status'))
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)
    expect(world.spawns.slice(2).map(spawn => spawn.prompt)).toEqual([dreamPrompt('dream', 6, WORK, [WORK_WEB]), dreamPrompt('dream', 6, DOCS, [])])
  })

  test('below the count a handoff only counts', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: { ...FILES, ...PROJECT_FILES }, mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 1 })
    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])
  })

  test('a failed handoff is not counted', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME, clearFails: true })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 4 })
  })

  test('a claim under 2 hours old, from another session, means a dream runs there: none starts here', async ($, on) => {
    const claim = { token: 'session-0@1', at: NOON - 60_000, handoffs: 5 }
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 6, claim }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 7, claim })
    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])
  })

  test('a claim 2 hours old has lapsed: this handoff takes the run over', async ($, on) => {
    const claim = { token: 'session-0@1', at: NOON - CLAIM_LEASE_MS, handoffs: 5 }
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 6, claim }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns.slice(1).map(spawn => spawn.prompt)).toEqual([dreamPrompt('dream', 7, WORK, [WORK_WEB]), dreamPrompt('dream', 7, DOCS, [])])
    expect(dreamOf(world)).toEqual({ handoffs: 0, claim: { ...OURS, handoffs: 7 } })
  })

  test('two sessions at once: the one whose claim is read back starts it, the other stands down', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1)

    const theirs = { handoffs: 5, claim: { token: `session-2@${NOON + 1}`, at: NOON + 1, handoffs: 5 } }
    world.files.set(pathKey(DREAM_FILE), { path: DREAM_FILE, text: JSON.stringify(theirs) })
    await clock.advance(CLAIM_SETTLE_MS)

    expect(world.spawns.map(spawn => spawn.subagentType)).toEqual(['fork'])
    expect(dreamOf(world)).toEqual(theirs)
  })

  test('without a dream skill: one line, and the count starts over', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 4 }), mtimes: NEW, home: HOME, listed: ['skillhub-log'] })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toEqual({ handoffs: 0 })
    expect(world.notes).toEqual(['context-meter: 5 handoffs since the last dream, but no dream skill is installed; the count starts over'])
  })

  test('a dream skill listed only under the learning-loop prefix is run by that name', async ($, on) => {
    const world = meterWorld(on, {
      percent: 55,
      files: filesWith({ handoffs: 4 }),
      mtimes: NEW,
      home: HOME,
      listed: ['learning-loop:skillhub-log', 'learning-loop:dream'],
    })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns.slice(1).map(spawn => spawn.prompt)).toEqual([
      dreamPrompt('learning-loop:dream', 5, WORK, [WORK_WEB]),
      dreamPrompt('learning-loop:dream', 5, DOCS, []),
    ])
    expect(world.spawns[1]?.prompt).toContain('`learning-loop:dream`')
  })

  test('CLAUDE_CONFIG_DIR, in Windows spelling, is where the projects are read', async ($, on) => {
    const config = 'C:\\Cfg'
    const work = 'C:/Cfg/projects/C--Users-X-work'
    const world = meterWorld(on, {
      percent: 55,
      files: { ...FILES, ...dreamText({ handoffs: 4 }), [`${work}/memory/fact.md`]: 'A fact.', [`${work}/s1.jsonl`]: '{}' },
      mtimes: { [`${work}/s1.jsonl`]: NOON - HOUR },
      home: HOME,
      configDir: config,
    })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns.slice(1).map(spawn => spawn.prompt)).toEqual([dreamPrompt('dream', 5, work, [])])
  })

  test('the option at 0 counts nothing', { options: { dreamEvery: 0 } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: { ...FILES, ...PROJECT_FILES }, mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(dreamOf(world)).toBeUndefined()
  })

  test('the option sets the count', { options: { dreamEvery: 2 } }, async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: filesWith({ handoffs: 1 }), mtimes: NEW, home: HOME })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.spawns[1]?.prompt).toBe(dreamPrompt('dream', 2, WORK, [WORK_WEB]))
  })

  test('with no home folder named, nothing is counted', async ($, on) => {
    const world = meterWorld(on, { percent: 55, files: FILES })
    const clock = mock.clock(on, { now: NOON })
    await $.session.start(SESSION)
    await $.command.run(cmd('handoff'))
    await clock.advance(1 + CLAIM_SETTLE_MS)

    expect(world.writes).toEqual([DOC])
  })

  describe('the lessons agent (lessons design 3.7)', () => {
    const LESSONS = `${HOME}/.claude/lessons.md`
    const STAMP = `${HOME}/.claude/lessons.last-dream`
    const seconds = (ms: number): string => String(Math.floor(ms / 1_000))
    const PROJECT_SPAWNS = [
      { prompt: dreamPrompt('dream', 5, WORK, [WORK_WEB]), description: 'dream: work', subagentType: 'general-purpose', model: 'sonnet' },
      { prompt: dreamPrompt('dream', 5, DOCS, []), description: 'dream: docs', subagentType: 'general-purpose', model: 'sonnet' },
    ]
    const LESSONS_SPAWN = { prompt: lessonsDreamPrompt('dream', 5, LESSONS), description: 'dream: lessons', subagentType: 'general-purpose', model: 'sonnet' }
    const withLessons = (stamp?: string): Record<string, string> => ({
      ...filesWith({ handoffs: 4 }),
      [LESSONS]: '# Lessons\n',
      ...(stamp === undefined ? {} : { [STAMP]: stamp }),
    })

    test('the shared file changed since its stamp: the lessons agent starts after the project agents', async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: withLessons(seconds(NOON - HOUR)), mtimes: { ...NEW, [LESSONS]: NOON - 60_000 }, home: HOME })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.spawns.slice(1)).toEqual([...PROJECT_SPAWNS, LESSONS_SPAWN])
      expect(world.notes).toEqual(['context-meter: 5 handoffs since the last dream, so 3 dream agents are running in the background: work, docs, lessons'])
    })

    test('the shared file unchanged since its stamp: no lessons agent', async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: withLessons(seconds(NOON - HOUR)), mtimes: { ...NEW, [LESSONS]: NOON - HOUR + 412 }, home: HOME })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.spawns.slice(1)).toEqual(PROJECT_SPAWNS)
    })

    test('only the shared file changed: the lessons agent alone starts, and the count drops', async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: withLessons(), mtimes: { ...OLD, [LESSONS]: NOON - 60_000 }, home: HOME })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.spawns.slice(1)).toEqual([LESSONS_SPAWN])
      expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
      expect(world.notes).toEqual(['context-meter: 5 handoffs since the last dream, so a dream agent is running in the background: lessons'])
    })

    test('nine projects new and the shared file changed: eight project agents and the lessons agent', async ($, on) => {
      const nine: Record<string, string> = {}
      const times: Record<string, number> = { [LESSONS]: NOON - 60_000 }
      for (let i = 0; i < 9; i++) {
        const project = `${PROJECTS}/C--Users-X-p${i}`
        nine[`${project}/memory/MEMORY.md`] = '- [Fact](fact.md) — a fact'
        nine[`${project}/memory/fact.md`] = '---\nname: fact\n---\nA fact.'
        nine[`${project}/s.jsonl`] = '{}'
        times[`${project}/s.jsonl`] = NOON - (i + 1) * HOUR
      }
      const world = meterWorld(on, { percent: 55, files: { ...FILES, ...dreamText({ handoffs: 4 }), ...nine, [LESSONS]: '# Lessons\n' }, mtimes: times, home: HOME })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.spawns.slice(1).map(spawn => spawn.description)).toEqual([
        'dream: p0',
        'dream: p1',
        'dream: p2',
        'dream: p3',
        'dream: p4',
        'dream: p5',
        'dream: p6',
        'dream: p7',
        'dream: lessons',
      ])
    })

    test('the lessons agent refused: one line naming it, and the project agents still start', async ($, on) => {
      const world = meterWorld(on, { percent: 55, files: withLessons(), mtimes: { ...NEW, [LESSONS]: NOON - 60_000 }, home: HOME })
      world.denySpawn = spawn => (spawn.description === 'dream: lessons' ? 'busy' : undefined)
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.notes).toEqual([
        'context-meter: the dream of lessons did not start: busy',
        'context-meter: 5 handoffs since the last dream, so 2 dream agents are running in the background: work, docs',
      ])
      expect(dreamOf(world)).toEqual({ handoffs: 0, claim: OURS })
    })

    test('CLAUDE_CONFIG_DIR, in Windows spelling, is where the shared file is read', async ($, on) => {
      const work = 'C:/Cfg/projects/C--Users-X-work'
      const world = meterWorld(on, {
        percent: 55,
        files: { ...FILES, ...dreamText({ handoffs: 4 }), [`${work}/memory/fact.md`]: 'A fact.', [`${work}/s1.jsonl`]: '{}', 'C:/Cfg/lessons.md': '# Lessons\n' },
        mtimes: { [`${work}/s1.jsonl`]: NOON - HOUR, 'C:/Cfg/lessons.md': NOON - 60_000 },
        home: HOME,
        configDir: 'C:\\Cfg',
      })
      const clock = mock.clock(on, { now: NOON })
      await $.session.start(SESSION)
      await $.command.run(cmd('handoff'))
      await clock.advance(1 + CLAIM_SETTLE_MS)

      expect(world.spawns.slice(1).map(spawn => spawn.prompt)).toEqual([dreamPrompt('dream', 5, work, []), lessonsDreamPrompt('dream', 5, 'C:/Cfg/lessons.md')])
    })
  })
})

describe("quiet reports: a dream agent's report is one line (spec 4.7, probe 16)", () => {
  const AGENTS = new Map([['a1b2', 'work']])
  // A plugin's agent reports as a peer agent-message, every line of its report indented two spaces (probe 16).
  const report = (id: string, lines: readonly string[] = []) =>
    `<agent-message from="${id}">\n[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:\n${lines
      .flatMap(line => line.split('\n'))
      .map(line => `  ${line}\n`)
      .join('')}</agent-message>`
  const note = (id: string, result?: string) =>
    `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent "dream: work" completed</summary>\n${result === undefined ? '' : `<result>${result}</result>\n`}</task-notification>`

  test("a dream agent's report becomes its project and the report's first line", () => {
    expect(quietLineOf(report('a1b2', ['', '3 added, 1 updated, 0 merged, 0 removed', 'Added feedback_x.md']), AGENTS, 'peer')).toEqual({
      id: 'a1b2',
      line: 'dream work: 3 added, 1 updated, 0 merged, 0 removed',
    })
    expect(quietLineOf(`Another Claude session sent a message:\n${report('a1b2', ['3 added'])}`, AGENTS, 'peer')?.line).toBe('dream work: 3 added')
  })

  test('a task notification naming a dream agent reads the same way', () => {
    expect(quietLineOf(note('a1b2', '\n3 added, 1 updated, 0 merged, 0 removed\nAdded feedback_x.md'), AGENTS, 'task-notification')?.line).toBe(
      'dream work: 3 added, 1 updated, 0 merged, 0 removed',
    )
  })

  test('a report with no lines says finished; a long first line is cut to 200', () => {
    expect(quietLineOf(report('a1b2'), AGENTS, 'peer')?.line).toBe('dream work: finished')
    expect(quietLineOf(note('a1b2'), AGENTS, 'task-notification')?.line).toBe('dream work: finished')
    const line = quietLineOf(report('a1b2', ['x'.repeat(500)]), AGENTS, 'peer')?.line ?? ''
    expect(line).toBe(`dream work: ${'x'.repeat(REPORT_LINE_LIMIT - 1)}…`)
  })

  test("the lessons agent's report is one line, labelled lessons (lessons design 3.7)", () => {
    expect(quietLineOf(report('c3d4', ['1 merged']), new Map([['c3d4', LESSONS_LABEL]]), 'peer')?.line).toBe('dream lessons: 1 merged')
  })

  test('a report of another agent, or none, is not a dream report', () => {
    expect(quietLineOf(report('zz99', ['done']), AGENTS, 'peer')).toBeUndefined()
    expect(quietLineOf(note('zz99', 'done'), AGENTS, 'task-notification')).toBeUndefined()
    expect(quietLineOf('no tags at all', AGENTS, 'peer')).toBeUndefined()
  })

  test("a dream agent's frame quoted inside another report is not its report: each origin is read its own way", () => {
    // A background task's output that quotes a dream agent's report, e.g. a tail of a transcript.
    expect(quietLineOf(note('zz99', report('a1b2', ['3 added'])), AGENTS, 'task-notification')).toBeUndefined()
    // Another agent's report quoting one: the engine indents every report line, so the quote never starts a line.
    expect(quietLineOf(report('zz99', [report('a1b2', ['3 added'])]), AGENTS, 'peer')).toBeUndefined()
    expect(quietLineOf(`see <agent-message from="a1b2">`, AGENTS, 'peer')).toBeUndefined()
    // A peer message names its agent only in the agent-message tag, never in a <task-id>.
    expect(quietLineOf(note('a1b2', '3 added'), AGENTS, 'peer')).toBeUndefined()
  })

  test("a report of no dream agent of this session passes, as does the person's own prompt", async ($, on) => {
    const world = meterWorld(on, { percent: 10 })
    await $.session.start(SESSION)
    await $.prompt.submit({ text: report('a1b2', ['3 added']), origin: { kind: 'peer' } } as never)
    await $.prompt.submit({ text: note('a1b2', '3 added'), origin: { kind: 'task-notification' } } as never)
    await $.prompt.submit({ text: 'carry on', origin: { kind: 'composer' } } as never)
    expect(world.submitted).toEqual([report('a1b2', ['3 added']), note('a1b2', '3 added'), 'carry on'])
  })
})
