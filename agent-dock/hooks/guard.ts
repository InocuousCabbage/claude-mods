import type { DockRecord } from '../types'
import { isAbsolute, isInside, joinPath, pathKey, resolveDots } from './paths'
import { slugOf } from './project'
import { livenessOf } from './record'

export const GIT_WRITE_VERBS = ['add', 'commit', 'checkout', 'switch', 'reset', 'stash', 'rebase', 'merge', 'pull', 'cherry-pick', 'restore', 'clean', 'push'] as const

/** git's global options that take the next word as their value. */
const OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])

const unquote = (token: string): string => token.replace(/^["']|["']$/g, '')

const isGit = (token: string): boolean => /(^|[\\/])git(\.exe)?$/i.test(unquote(token))

/** Ends of a command, plus the opening and closing of a substitution or a group. */
const SEPARATORS = /&&|\|\||\$\(|[;|\n&()`]/

/** The first git verb in a shell command that changes git state, or null. A quoted string is scanned as a command of its own. */
export const gitWriteVerbIn = (command: string): string | null => {
  for (const part of command.split(SEPARATORS)) {
    const tokens = part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? ''
      if (/^["']/.test(token)) {
        const inner = gitWriteVerbIn(token.slice(1, -1))
        if (inner !== null) return inner
      }
      if (!isGit(token)) continue
      let j = i + 1
      while (j < tokens.length && (tokens[j] ?? '').startsWith('-')) j += OPTIONS_WITH_VALUE.has(tokens[j] ?? '') ? 2 : 1
      const verb = tokens[j]?.toLowerCase()
      if (verb !== undefined && (GIT_WRITE_VERBS as readonly string[]).includes(verb)) return verb
    }
  }
  return null
}

/**
 * The live session that owns this session's working copy, when this one is second; null otherwise.
 * The record of this session's own earlier id (`continuedFrom`, left by a /clear whose old file stayed) never counts.
 */
export const ownerOf = (
  self: { sessionId: string; startedAt: number; workingCopy: string | null; share: boolean; continuedFrom: string | null },
  records: readonly DockRecord[],
  now: number,
): DockRecord | null => {
  if (self.workingCopy === null || self.share) return null
  const key = pathKey(self.workingCopy)
  const earlier = records.filter(
    record =>
      record.sessionId !== self.sessionId &&
      record.sessionId !== self.continuedFrom &&
      record.workingCopy !== null &&
      pathKey(record.workingCopy) === key &&
      livenessOf(record, now) === 'live' &&
      (record.startedAt < self.startedAt || (record.startedAt === self.startedAt && record.sessionId < self.sessionId)),
  )
  return [...earlier].sort((a, b) => a.startedAt - b.startedAt || (a.sessionId < b.sessionId ? -1 : 1))[0] ?? null
}

export const denyReasonOf = (ownerName: string): string =>
  `Another Claude session (${ownerName}) is working in this copy of the repo. Move this session to its own worktree first (/worktree), or ask the person to run /dock-share.`

export const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const

export const SHELL_TOOLS = ['Bash', 'PowerShell'] as const

/** The deny reason for a tool call while this session is second, or null to let it run. */
export const guardVerdictOf = (args: {
  tool: string
  input: Readonly<Record<string, unknown>>
  ownerName: string
  workingCopy: string | null
  cwd: string
}): string | null => {
  if (args.ownerName === '' || args.workingCopy === null) return null
  if ((EDIT_TOOLS as readonly string[]).includes(args.tool)) {
    const raw = String(args.input.file_path ?? args.input.notebook_path ?? '')
    if (raw === '') return null
    const path = resolveDots(isAbsolute(raw) ? raw : joinPath(args.cwd, raw))
    return isInside(path, args.workingCopy) ? denyReasonOf(args.ownerName) : null
  }
  if ((SHELL_TOOLS as readonly string[]).includes(args.tool)) {
    return gitWriteVerbIn(String(args.input.command ?? '')) === null ? null : denyReasonOf(args.ownerName)
  }
  return null
}

export const worktreePromptOf = (args: { home: string; repo: string; name: string }): string => {
  const slug = slugOf(args.name) || 'session'
  const path = /^[A-Za-z]:/.test(args.home)
    ? `${args.home.replace(/\//g, '\\')}\\worktrees\\${args.repo}\\${slug}`
    : `${args.home}/worktrees/${args.repo}/${slug}`
  return [
    'Run /superpowers:using-git-worktrees to move this session into its own worktree:',
    `1. Create it at ${path} on a new branch agent/${slug} from the current branch.`,
    '2. Copy every .env* file from the main copy into the same places in the worktree.',
    '3. If the project has a lockfile, run its clean install (npm ci for package-lock.json).',
    '4. Switch this session into the worktree with the EnterWorktree tool, using path.',
  ].join('\n')
}
