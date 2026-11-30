import { dirOf, normPath } from './paths'

export type GitFacts = { workingCopy: string; mainCopy: string; branch: string | null; ahead: number; behind: number; dirty: number }

/** The main working copy from `git rev-parse --git-common-dir`: the folder holding `.git`. */
export const mainCopyOf = (commonDir: string, workingCopy: string): string => {
  const dir = normPath(commonDir.trim())
  return /\/\.git$/i.test(dir) ? dirOf(dir) : workingCopy
}

/** `git rev-list --left-right --count <upstream>...HEAD` prints "behind<TAB>ahead". */
export const aheadBehindOf = (stdout: string): { ahead: number; behind: number } => {
  const [behind = 0, ahead = 0] = stdout
    .trim()
    .split(/\s+/)
    .map(part => Number.parseInt(part, 10))
    .map(n => (Number.isFinite(n) ? n : 0))
  return { ahead, behind }
}

export const dirtyOf = (porcelain: string): number => porcelain.split('\n').filter(line => line.trim() !== '').length
