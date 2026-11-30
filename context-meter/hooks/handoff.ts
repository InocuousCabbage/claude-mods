import type { Exchange } from '../types'
import { baseOf, dirOf, isAbsolute, isInside, joinPath, normPath, pathKey, relOf, resolveDots } from './paths'

/** Context files by name (compared case-insensitively), plus any ARCHITECTURE*.md. */
export const CONTEXT_NAMES = ['CLAUDE.md', 'CONTEXT.md', 'AGENTS.md', 'HANDOFF.md', 'DESIGN.md'] as const

/** The files whose text may carry a rule for where handoff docs go. */
export const RULE_NAMES = ['CLAUDE.md', 'CONTEXT.md'] as const

/** Each rule file's text is cut to this many characters before it goes in the prompt. */
export const RULE_TEXT_LIMIT = 40_000

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export const isContextName = (name: string): boolean =>
  CONTEXT_NAMES.some(known => sameName(known, name)) || /^architecture.*\.md$/i.test(name)

export const isRuleFile = (path: string): boolean => RULE_NAMES.some(known => sameName(known, baseOf(path)))

/** The folders from `cwd` up to `root`, innermost first; `[cwd]` alone when `cwd` is outside `root`. */
export const foldersUp = (cwd: string, root: string): string[] => {
  const start = normPath(cwd)
  if (!isInside(start, root)) return [start]
  const out: string[] = []
  let at = start
  for (;;) {
    out.push(at)
    if (relOf(at, root) === '') return out
    const up = dirOf(at)
    if (up === at) return out
    at = up
  }
}

/** The context files in each folder's listing, outermost folder first, names sorted within a folder. */
export const contextFilesFrom = (listings: readonly { folder: string; names: readonly string[] }[]): string[] =>
  [...listings].reverse().flatMap(({ folder, names }) => names.filter(isContextName).sort().map(name => joinPath(folder, name)))

/** Where handoffs go by default: the innermost folder holding a CLAUDE.md or CONTEXT.md, else `root`. */
export const projectRootOf = (contextFiles: readonly string[], root: string): string =>
  contextFiles
    .filter(isRuleFile)
    .map(dirOf)
    .reduce((best, folder) => (folder.length > best.length ? folder : best), normPath(root))

/** A 2-4 word kebab-case slug. */
export const slugOf = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(word => word !== '').slice(0, 4).join('-') || 'session'

/** YYYY-MM-DD of a time, in the machine's local time zone. */
export const dateOf = (ms: number): string => {
  const date = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export const defaultDocPath = (projectRoot: string, date: string, topic: string): string =>
  joinPath(projectRoot, 'handoffs', `HANDOFF-${date}-${slugOf(topic)}.md`)

export type RuleFile = { path: string; text: string }

/** How many of the last turns a handoff doc carries word for word. */
export const EXCHANGES_KEPT = 2

/** Each prompt or reply is cut to this many characters in the doc. */
export const EXCHANGE_TEXT_LIMIT = 12_000

/** The last EXCHANGES_KEPT turns once a turn ends with `prompt` and `reply`; a turn with neither is skipped. */
export const keptExchanges = (kept: readonly Exchange[], prompt: string, reply: string): Exchange[] =>
  prompt.trim() === '' && reply.trim() === '' ? [...kept] : [...kept, { prompt, reply }].slice(-EXCHANGES_KEPT)

/** `text` in a fence longer than any run of backticks inside it, cut to EXCHANGE_TEXT_LIMIT; `missing` when it is blank. */
const fenced = (text: string, language: string, missing: string): string => {
  if (text.trim() === '') return missing
  const shown = text.slice(0, EXCHANGE_TEXT_LIMIT)
  const longest = Math.max(0, ...(shown.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  const cut = text.length > EXCHANGE_TEXT_LIMIT ? `\n\n(cut here: ${text.length - EXCHANGE_TEXT_LIMIT} more characters left out)` : ''
  return `${fence}${language}\n${shown}\n${fence}${cut}`
}

/**
 * The doc's last section: the last turns word for word, oldest first, copied by the mod rather than retold by the
 * fork, so a reply the /clear takes off the screen before the person reads it is still whole; '' when there are none.
 */
export const exchangesSection = (exchanges: readonly Exchange[]): string => {
  if (exchanges.length === 0) return ''
  const turns = exchanges.length === 1 ? 'the last turn' : `each of the last ${exchanges.length} turns`
  const parts = exchanges.map((exchange, i) => {
    const title = i === exchanges.length - 1 ? `Exchange ${i + 1}, the last before the handoff` : `Exchange ${i + 1}`
    return [
      `### ${title}: the prompt`,
      fenced(exchange.prompt, '', '(none: the turn began without a typed prompt)'),
      `### ${title}: the reply`,
      fenced(exchange.reply, 'markdown', '(none: the turn ended without a visible reply)'),
    ].join('\n\n')
  })
  return [
    '## Last exchanges, word for word',
    `context-meter copied these from the conversation as this doc was written: the prompt ${turns} began with, and the agent's final reply. ` +
      "The /clear after the handoff took them off the person's screen, so they may not have read the last reply.",
    ...parts,
  ].join('\n\n')
}

/** The doc to save: a coverage note when there is one, the fork's markdown, then the last exchanges when there are any. */
export const docWithExchanges = (markdown: string, exchanges: readonly Exchange[], note = ''): string => {
  const section = exchangesSection(exchanges)
  const body = section === '' ? markdown : `${markdown.trimEnd()}\n\n${section}\n`
  return note === '' ? body : `${note}\n\n${body}`
}

/** How much of the last prompt the fork echoes back, and the coverage check compares. */
export const COVERAGE_PROMPT_CHARS = 200

/** Whitespace collapsed, a trailing ellipsis (a model's mark of a cut) dropped, and cut to COVERAGE_PROMPT_CHARS. */
const promptKey = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*(…|\.\.\.)$/, '')
    .slice(0, COVERAGE_PROMPT_CHARS)

const samePrompt = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a)

/**
 * A warning for the top of the doc when the fork's view of the conversation stops before the last turn (tracker #67):
 * the prompt the fork names as the last it saw is an earlier turn's, not the last turn's. Only that positive evidence
 * raises it: a prompt that matches no kept turn (the fork's own request echoed, a task notification worded differently)
 * says nothing about coverage. '' when there are no turns, or when the fork named no prompt.
 */
export const coverageNote = (exchanges: readonly Exchange[], lastPrompt: string | undefined, sessionId: string): string => {
  const last = exchanges[exchanges.length - 1]
  if (last === undefined || lastPrompt === undefined) return ''
  const seen = promptKey(lastPrompt)
  const began = promptKey(last.prompt)
  if (samePrompt(seen, began)) return ''
  if (!exchanges.slice(0, -1).some(earlier => samePrompt(seen, promptKey(earlier.prompt)))) return ''
  const unanswered = last.reply.trim() === '' ? ', and ended without a reply (interrupted?)' : ''
  return (
    `> **⚠ context-meter: this handoff may not cover the last turn.** It was written from the conversation up to «${seen}», ` +
    `but the last turn began with «${began}»${unanswered}. Rebuild *Where things stand* from the transcript ` +
    `(session \`${sessionId}\`) before trusting it.`
  )
}

export const forkPrompt = (args: {
  date: string
  repoRoot: string
  projectRoot: string
  rules: readonly RuleFile[]
  appendsExchanges?: boolean
}): string => {
  const rules =
    args.rules.length === 0
      ? 'No CLAUDE.md or CONTEXT.md files were found.'
      : args.rules.map(rule => `<file path="${rule.path}">\n${rule.text.slice(0, RULE_TEXT_LIMIT)}\n</file>`).join('\n\n')

  return [
    'Write a handoff document so a fresh Claude session, with no memory of this conversation, can continue this work.',
    '',
    `Today is ${args.date}. The repository root is ${args.repoRoot}.`,
    '',
    "The project's instruction files follow. If any of them says where handoff documents are saved or how they are named, follow that rule exactly.",
    `Otherwise save it to ${args.projectRoot}/handoffs/HANDOFF-${args.date}-<topic>.md, where <topic> is a 2-4 word kebab-case slug of this session's work.`,
    '',
    rules,
    '',
    'Write the document in Markdown with exactly these sections, in this order:',
    '## Goal',
    '## Where things stand',
    '## Done',
    '## In progress',
    '## Next steps (numbered; make the first step concrete enough to start on at once)',
    '## Decisions and why',
    '## Gotchas',
    '## Files touched',
    '## How to verify',
    '## Open questions',
    '',
    'In "Where things stand", say what the person was last asked or told to do and has not yet answered or done.',
    ...(args.appendsExchanges === true
      ? [
          'context-meter adds the last exchanges with the person word for word after your document, so do not copy them into it.',
        ]
      : []),
    '',
    'Reply with JSON only, with no code fence and no other text:',
    `{"path": "<absolute path of the document>", "topic": "<the slug>", "markdown": "<the whole document>", "lastPrompt": "<the first ${COVERAGE_PROMPT_CHARS} characters of the last user-role message before this request, whatever sent it (the person, a plugin in their place, or a task notification), as you see it>"}`,
  ].join('\n')
}

export type ForkReply = { path?: string; topic?: string; markdown: string; lastPrompt?: string }

/** The fork's JSON reply, tolerating a code fence or words around it; null when it has no markdown. */
export const parseForkReply = (text: string): ForkReply | null => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
    if (typeof value.markdown !== 'string' || value.markdown.trim() === '') return null
    const reply: ForkReply = { markdown: value.markdown }
    if (typeof value.path === 'string' && value.path.trim() !== '') reply.path = value.path.trim()
    if (typeof value.topic === 'string' && value.topic.trim() !== '') reply.topic = value.topic.trim()
    if (typeof value.lastPrompt === 'string') reply.lastPrompt = value.lastPrompt
    return reply
  } catch {
    return null
  }
}

/** Folders a handoff never writes into (compared case-insensitively): git's own, and Claude Code's settings, commands and agents. */
export const BLOCKED_FOLDERS = ['.git', '.claude'] as const

/** True when no segment of `path` is a blocked folder and its file name is not a context file's: a doc must not change how later sessions behave. */
export const isHarmlessDocPath = (path: string): boolean =>
  !normPath(path)
    .split('/')
    .some(segment => BLOCKED_FOLDERS.some(folder => sameName(folder, segment))) && !isContextName(baseOf(path))

/** The path to write: the fork's, when it is a harmless .md file inside the repo; else the default. */
export const chooseDocPath = (args: { proposed?: string; repoRoot: string; projectRoot: string; date: string; topic?: string }): string => {
  if (args.proposed !== undefined) {
    const absolute = resolveDots(isAbsolute(args.proposed) ? args.proposed : joinPath(args.projectRoot, args.proposed))
    if (isInside(absolute, args.repoRoot) && /\.md$/i.test(absolute) && isHarmlessDocPath(absolute)) return absolute
  }
  return defaultDocPath(args.projectRoot, args.date, args.topic ?? 'session')
}

/** `path` with `-n` before its extension; n of 1 or less is the path itself. */
export const suffixed = (path: string, n: number): string =>
  n <= 1 ? path : path.replace(/(\.md)?$/i, extension => `-${n}${extension}`)

/**
 * The prompt the cleared session starts with. CLAUDE.md is left out: Claude Code loads it by itself. With the last
 * exchanges in the doc, the new session first shows again what the cleared reply asked of the person; when that reply
 * was waiting on an answer, it then asks the open questions again as ones the person can answer, and waits.
 */
export const resumePrompt = (docPath: string, contextFiles: readonly string[], hasExchanges = false): string => {
  const toRead = contextFiles.filter(path => !sameName(baseOf(path), 'CLAUDE.md') && pathKey(path) !== pathKey(docPath))
  const first =
    toRead.length === 0
      ? 'First read it.'
      : `First read it, then read these project context files:\n${toRead.map(path => `- ${path}`).join('\n')}`
  if (!hasExchanges) {
    return `Continue the work from the handoff at ${docPath}. ${first}\nThen give me a 3-line status and carry on with the next step it lists.`
  }
  return [
    `Continue the work from the handoff at ${docPath}. ${first}`,
    'Its last section holds our last exchanges word for word. The /clear took them off my screen, so I may not have read your last reply: ' +
      'if it asked me anything or gave me steps to follow, show me those parts again first, word for word.',
    'Then give me a 3-line status and carry on with the next step it lists, unless your last reply was waiting on my answer. ' +
      'In that case, after the status, ask me each open question again as one I can answer (with the AskUserQuestion tool, if you have it), and wait for my answers.',
  ].join('\n')
}
