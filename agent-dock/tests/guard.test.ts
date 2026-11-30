import { describe, expect, test } from 'claude-code/testing'

import { denyReasonOf, GIT_WRITE_VERBS, gitWriteVerbIn, guardVerdictOf, ownerOf, worktreePromptOf } from '../hooks/guard'
import { recordOf, REPO } from './fixtures'

describe('git write verbs (review focus 5)', () => {
  test('found in every form', () => {
    expect(gitWriteVerbIn('git add -A')).toBe('add')
    expect(gitWriteVerbIn('cd apps/web && git add -A && git commit -m x')).toBe('add')
    expect(gitWriteVerbIn('git -C . commit -m "x"')).toBe('commit')
    expect(gitWriteVerbIn('git -c core.pager=cat push origin main')).toBe('push')
    expect(gitWriteVerbIn('git --no-pager stash')).toBe('stash')
    expect(gitWriteVerbIn('"C:\\Program Files\\Git\\cmd\\git.exe" checkout main')).toBe('checkout')
    expect(gitWriteVerbIn('git.exe reset --hard')).toBe('reset')
    expect(gitWriteVerbIn('npm test; git restore .')).toBe('restore')
    expect(gitWriteVerbIn('git status | cat\ngit clean -fd')).toBe('clean')
  })

  test('found inside quotes and substitutions', () => {
    expect(gitWriteVerbIn('bash -c "git commit -m x"')).toBe('commit')
    expect(gitWriteVerbIn("pwsh -Command 'git push'")).toBe('push')
    expect(gitWriteVerbIn('echo $(git stash)')).toBe('stash')
    expect(gitWriteVerbIn('echo `git add .`')).toBe('add')
    expect(gitWriteVerbIn('(git reset --hard)')).toBe('reset')
  })

  test('every listed verb is found', () => {
    expect(GIT_WRITE_VERBS).toHaveLength(13)
    for (const verb of GIT_WRITE_VERBS) expect(gitWriteVerbIn(`git ${verb} x`)).toBe(verb)
  })

  test('read-only git and the worktree move are allowed', () => {
    expect(gitWriteVerbIn('git status')).toBe(null)
    expect(gitWriteVerbIn('git log --grep=add --oneline')).toBe(null)
    expect(gitWriteVerbIn('git diff HEAD~1')).toBe(null)
    expect(gitWriteVerbIn('git worktree add ../wt -b agent/x')).toBe(null)
    expect(gitWriteVerbIn('git branch')).toBe(null)
    expect(gitWriteVerbIn('npm run build')).toBe(null)
  })
})

describe('who is second', () => {
  const now = 100_000
  const self = { sessionId: 'me', startedAt: 2_000, workingCopy: REPO, share: false, continuedFrom: null }

  test('an earlier live session in the same copy owns it, however the path is spelled', () => {
    const owner = recordOf({ sessionId: 'a', startedAt: 1_000, workingCopy: 'c:\\users\\x\\onedrive - contoso company\\storefront-repo', updatedAt: now })
    expect(ownerOf(self, [owner], now)?.sessionId).toBe('a')
  })

  test('a later session, another copy, an unresponsive one, or share: not second', () => {
    expect(ownerOf(self, [recordOf({ sessionId: 'b', startedAt: 3_000, updatedAt: now })], now)).toBe(null)
    expect(ownerOf(self, [recordOf({ sessionId: 'c', startedAt: 1_000, workingCopy: 'C:/Users/X/worktrees/storefront-repo/x', updatedAt: now })], now)).toBe(null)
    expect(ownerOf(self, [recordOf({ sessionId: 'd', startedAt: 1_000, updatedAt: now - 31_000 })], now)).toBe(null)
    expect(ownerOf({ ...self, share: true }, [recordOf({ sessionId: 'e', startedAt: 1_000, updatedAt: now })], now)).toBe(null)
    expect(ownerOf({ ...self, workingCopy: null }, [recordOf({ sessionId: 'f', startedAt: 1_000, updatedAt: now })], now)).toBe(null)
  })

  test('a tie goes to the smaller session id', () => {
    expect(ownerOf({ ...self, sessionId: 'm' }, [recordOf({ sessionId: 'a', startedAt: 2_000, updatedAt: now })], now)?.sessionId).toBe('a')
    expect(ownerOf({ ...self, sessionId: 'a' }, [recordOf({ sessionId: 'm', startedAt: 2_000, updatedAt: now })], now)).toBe(null)
  })

  test("never second to its own earlier id, a /clear's file that was not removed (F-M4)", () => {
    const ghost = recordOf({ sessionId: 'a-before-clear', startedAt: 2_000, updatedAt: now })
    expect(ownerOf({ ...self, sessionId: 'b-after-clear', continuedFrom: 'a-before-clear' }, [ghost], now)).toBe(null)
    expect(ownerOf({ ...self, sessionId: 'b-after-clear', continuedFrom: null }, [ghost], now)?.sessionId).toBe('a-before-clear')
  })
})

describe('the verdict', () => {
  const base = { ownerName: 'sql-schema', workingCopy: REPO, cwd: `${REPO}/apps/customer-workspace` }
  const reason = denyReasonOf('sql-schema')

  test('the deny reason, word for word', () => {
    expect(reason).toBe('Another Claude session (sql-schema) is working in this copy of the repo. Move this session to its own worktree first (/worktree), or ask the person to run /dock-share.')
  })

  test('edits inside the shared copy are denied, in any spelling', () => {
    expect(guardVerdictOf({ ...base, tool: 'Edit', input: { file_path: `${REPO}/apps/customer-workspace/src/a.ts` } })).toBe(reason)
    expect(guardVerdictOf({ ...base, tool: 'Write', input: { file_path: 'C:\\USERS\\X\\OneDrive - Contoso Company\\storefront-repo\\x.md' } })).toBe(reason)
    expect(guardVerdictOf({ ...base, tool: 'Edit', input: { file_path: 'src/a.ts' } })).toBe(reason)
    expect(guardVerdictOf({ ...base, tool: 'NotebookEdit', input: { notebook_path: `${REPO}/n.ipynb` } })).toBe(reason)
  })

  test('edits outside it, reads, and safe shell commands are allowed', () => {
    expect(guardVerdictOf({ ...base, tool: 'Edit', input: { file_path: 'C:/Users/X/.claude/notes.md' } })).toBe(null)
    expect(guardVerdictOf({ ...base, tool: 'Edit', input: { file_path: `${REPO}/../elsewhere/a.ts` } })).toBe(null)
    expect(guardVerdictOf({ ...base, tool: 'Read', input: { file_path: `${REPO}/a.ts` } })).toBe(null)
    expect(guardVerdictOf({ ...base, tool: 'Bash', input: { command: 'git status' } })).toBe(null)
  })

  test('git writes through Bash or PowerShell are denied', () => {
    expect(guardVerdictOf({ ...base, tool: 'Bash', input: { command: 'git add -A' } })).toBe(reason)
    expect(guardVerdictOf({ ...base, tool: 'PowerShell', input: { command: 'git commit -m x' } })).toBe(reason)
  })

  test('nothing is denied when not second', () => {
    expect(guardVerdictOf({ ...base, ownerName: '', tool: 'Bash', input: { command: 'git add -A' } })).toBe(null)
  })
})

test('the worktree prompt names the worktree path and branch', () => {
  expect(worktreePromptOf({ home: 'C:/Users/X', repo: 'storefront-repo', name: 'Product Campaign' })).toBe(
    [
      'Run /superpowers:using-git-worktrees to move this session into its own worktree:',
      '1. Create it at C:\\Users\\X\\worktrees\\storefront-repo\\product-campaign on a new branch agent/product-campaign from the current branch.',
      '2. Copy every .env* file from the main copy into the same places in the worktree.',
      '3. If the project has a lockfile, run its clean install (npm ci for package-lock.json).',
      '4. Switch this session into the worktree with the EnterWorktree tool, using path.',
    ].join('\n'),
  )
})
