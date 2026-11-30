import { joinPath, normPath } from './paths'

/** The skills the learning fork runs after every handoff, when the option is left unset (spec 4.7). */
export const DEFAULT_LEARN_SKILLS = 'skillhub-log'

/** Handoffs per dream, when the option is left unset. */
export const DEFAULT_DREAM_EVERY = 5

/** The skill a dream runs, by its command name. */
export const DREAM_SKILL = 'dream'

/** The plugin that ships the learning skills. */
export const LEARNING_PLUGIN = 'learning-loop'

/**
 * The name to run a skill by: `name` when the session lists it, else `learning-loop:<name>` when it lists that and
 * `name` has no `:`; undefined when neither. A personal skill, listed by its bare name, so wins over the plugin's.
 */
export const resolveSkill = (name: string, listed: ReadonlySet<string>): string | undefined => {
  if (listed.has(name)) return name
  const prefixed = `${LEARNING_PLUGIN}:${name}`
  return !name.includes(':') && listed.has(prefixed) ? prefixed : undefined
}

/** The model the dream agents run on (spec 4.7). */
export const DREAM_MODEL = 'sonnet'

/** How long a session waits after writing its claim before reading it back. */
export const CLAIM_SETTLE_MS = 1_000

/** How long a claim stands: a younger one means a dream is running somewhere. */
export const CLAIM_LEASE_MS = 2 * 60 * 60 * 1_000

/** The skills from the option: names split on commas or spaces, a leading slash dropped, each once; '' is none. */
export const skillsOf = (option: unknown): string[] => {
  const text = option === undefined || option === null ? DEFAULT_LEARN_SKILLS : String(option)
  const names = text
    .split(/[\s,]+/)
    .map(name => name.replace(/^\/+/, ''))
    .filter(name => name !== '')
  return [...new Set(names)]
}

/** Handoffs per dream from the option: a whole number from 0 (off) to 100, else the default. */
export const dreamEveryOf = (option: unknown): number => {
  if (option === undefined || option === '' || option === null) return DEFAULT_DREAM_EVERY
  const n = Number(option)
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : DEFAULT_DREAM_EVERY
}

/** A dream's claim, and once the dream started its lease: who started it and when, and the handoffs it covers. */
export type DreamClaim = { token: string; at: number; handoffs: number }

/** `~/.claude/context-meter/dream.json`: the handoffs counted since the last dream, from every session. */
export type DreamFile = { handoffs: number; claim?: DreamClaim }

export const dreamFilePathOf = (home: string): string => joinPath(normPath(home), '.claude', 'context-meter', 'dream.json')

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

const claimOf = (value: unknown): DreamClaim | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const claim = value as Record<string, unknown>
  if (typeof claim.token !== 'string' || !isCount(claim.at) || !isCount(claim.handoffs)) return undefined
  return { token: claim.token, at: claim.at, handoffs: Math.floor(claim.handoffs) }
}

/** The file's text read as a DreamFile; text that does not parse, or no text, is a count of 0 with no claim. */
export const dreamFileOf = (text: string): DreamFile => {
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    const handoffs = isCount(value.handoffs) ? Math.floor(value.handoffs) : 0
    const claim = claimOf(value.claim)
    return claim === undefined ? { handoffs } : { handoffs, claim }
  } catch {
    return { handoffs: 0 }
  }
}

export const dreamFileText = (file: DreamFile): string => `${JSON.stringify(file, null, 2)}\n`

/** True while a claim stands: a dream started under it less than CLAIM_LEASE_MS ago. */
export const isClaimLive = (claim: DreamClaim | undefined, now: number): boolean =>
  claim !== undefined && now - claim.at < CLAIM_LEASE_MS

const codeList = (names: readonly string[]): string => names.map(name => `\`${name}\``).join(', then ')

/** The learning fork's prompt: run the skills over the conversation it inherited, and nothing else. */
export const learnPrompt = (skills: readonly string[], docPath: string, sessionId: string): string =>
  [
    'context-meter is handing this conversation off to a fresh session. You are a background fork of it, so the whole conversation is in your context.',
    `Your one task is to learn from it: run ${skills.length === 1 ? 'the skill' : 'these skills, in order:'} ${codeList(skills)} with the Skill tool, over this conversation up to the moment the handoff was asked for.`,
    "Do not continue the conversation's work. Do not change the project's files, and do not commit or push anything.",
    `The handoff document at ${docPath} summarizes the conversation, if a skill needs a summary.`,
    `This conversation's session id is \`${sessionId}\`; a skill that reads transcripts finds this conversation's (and its subagents') by that id.`,
    'Nobody is watching you. Where a skill would ask the person something, do not wait for an answer: decide as the skill says, and say in your report what you would have asked.',
    'End with a report of at most 8 lines: what each skill did.',
  ].join('\n')

/** The prompt that passes the learning fork's report to the new session, which a fork does not do by itself (spec 4.7); undefined for a blank report. */
export const learnReportPrompt = (report: string): string | undefined =>
  report.trim() === ''
    ? undefined
    : [
        "The learning fork that context-meter started at the handoff has finished. Its report follows, in its own words, not the person's.",
        'Tell the person in at most 3 lines what it filed and which lessons it wrote.',
        'If the report says something waits on the person, such as an approval or a choice, bring it up the way the report says, as its own question, and wait for their answer. Otherwise this turn is for that alone.',
        '',
        report.trim(),
      ].join('\n')

/** One dream agent's prompt: the dream skill over one project, the owner's folder first and then its members', unattended. */
export const dreamPrompt = (skill: string, handoffs: number, owner: string, members: readonly string[]): string =>
  [
    `context-meter started this run after ${handoffs} handoffs, one agent per project.`,
    `Run the \`${skill}\` skill with the Skill tool, with these args: ${[owner, ...members].map(path => `"${path}"`).join(' ')}`,
    "The first folder is the project whose memory you consolidate; any others are its members, the folders of sessions started in its subfolders.",
    'Nobody is watching you. Do not wait for a confirmation: the skill says what it does unattended.',
    'End with a report of at most 8 lines. Its first line is a one-line summary: `<n> added, <n> updated, <n> merged, <n> removed`.',
  ].join('\n')

/** The lessons agent's prompt: the dream skill over the shared lessons file alone, unattended (lessons design 3.7). */
export const lessonsDreamPrompt = (skill: string, handoffs: number, lessonsPath: string): string =>
  [
    `context-meter started this run after ${handoffs} handoffs. You look after the shared lessons file; other agents dream the projects.`,
    `Run the \`${skill}\` skill with the Skill tool, with this arg: "${lessonsPath}"`,
    'Nobody is watching you. Do not wait for a confirmation: the skill says what it does unattended.',
    'End with a report of at most 8 lines. Its first line is a one-line summary: `<n> added, <n> updated, <n> merged, <n> removed`.',
  ].join('\n')

/** The longest report line a dream agent's report is shown as. */
export const REPORT_LINE_LIMIT = 200

/** Where the engine's hand-back framing ends and the agent's own report begins (probe 16). */
const REPORT_FOLLOWS = 'The report follows:'

/** How a report reached the session: a plugin's agent as a peer agent-message (probe 16), else as a task notification. */
export type ReportOrigin = 'peer' | 'task-notification'

/**
 * The id of the agent a report is from, read as its origin writes it: a peer agent-message names it in its opening
 * tag, which starts a line (the engine indents every line of a report, so a tag quoted in one never does); a task
 * notification names it in its `<task-id>`. Undefined when the text names none.
 */
export const taskIdOf = (text: string, origin: ReportOrigin): string | undefined => {
  const id =
    origin === 'peer'
      ? /^<agent-message\b[^>]*\bfrom="([^"]+)"/m.exec(text)?.[1]
      : /^<task-id>\s*([^<\s]+)\s*<\/task-id>/m.exec(text)?.[1]
  return id === undefined || id === '' ? undefined : id
}

/** The agent's own report, read as its origin writes it: what follows the hand-back framing in an agent-message, or a notification's `<result>`; '' when there is none. */
const reportOf = (text: string, origin: ReportOrigin): string => {
  if (origin === 'task-notification') return /<result>([\s\S]*?)(?:<\/result>|$)/.exec(text)?.[1] ?? ''
  const message = /^<agent-message\b[^>]*>([\s\S]*?)(?:^<\/agent-message>|(?![\s\S]))/m.exec(text)?.[1] ?? ''
  const at = message.indexOf(REPORT_FOLLOWS)
  return at === -1 ? message : message.slice(at + REPORT_FOLLOWS.length)
}

/** The first non-blank line of an agent's report, cut to REPORT_LINE_LIMIT; '' when it has none. */
export const reportLineOf = (text: string, origin: ReportOrigin): string => {
  const line = reportOf(text, origin).split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > REPORT_LINE_LIMIT ? `${line.slice(0, REPORT_LINE_LIMIT - 1)}…` : line
}

/** The one line a dream agent's report is shown as instead of a turn; undefined when it is not one of `agents` (id → project). */
export const quietLineOf = (
  text: string,
  agents: ReadonlyMap<string, string>,
  origin: ReportOrigin,
): { id: string; line: string } | undefined => {
  const id = taskIdOf(text, origin)
  const project = id === undefined ? undefined : agents.get(id)
  if (id === undefined || project === undefined) return undefined
  const report = reportLineOf(text, origin)
  return { id, line: `dream ${project}: ${report === '' ? 'finished' : report}` }
}
