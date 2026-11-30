/**
 * The dream's plan (spec 4.7): which projects under `<config>/projects` have something new to dream,
 * read from folder metadata alone. A root has `memory/`; a member has none and belongs to the longest
 * root its name extends; an owner is a root with a memory file. Only owners are dreamed. Beside them,
 * one lessons job tidies the shared lessons file `<config>/lessons.md` when it changed since its stamp
 * (lessons design 3.7).
 */

/** How far back a project with no usable `.last-dream` is read. */
export const FIRST_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000

/** The most dream agents one dream starts. */
export const MAX_DREAM_AGENTS = 8

/** One folder under `<config>/projects`, as the mod read it. */
export type ProjectFolder = {
  /** The folder's name: its project's path with every character other than a letter or digit turned into `-`. */
  name: string
  path: string
  /** Whether it has a `memory/` folder, empty or not: Claude Code makes one for every project root. */
  hasMemory: boolean
  /** How many memory files `memory/` holds: `.md` files other than `MEMORY.md`. */
  memoryFiles: number
  /** `memory/.last-dream` as read; undefined when there is none. */
  lastDream?: string
  /** The newest top-level `*.jsonl` file's change time in ms; 0 when there is none. */
  newestTranscriptMs: number
}

/** One dream agent's work: an owner, its members, the window's start and the newest change in it. */
export type DreamGroup = { owner: ProjectFolder; members: ProjectFolder[]; sinceMs: number; newestMs: number }

/**
 * The window's start: `.last-dream`'s Unix seconds in ms, or FIRST_WINDOW_MS before now when it is missing, not a
 * positive number, or later than now (a stamp in ms, or a clock that ran fast, would otherwise stop the dream for good).
 */
export const windowStartOf = (lastDream: string | undefined, now: number): number => {
  const text = lastDream?.trim() ?? ''
  const ms = Number(text) * 1_000
  return text !== '' && Number.isFinite(ms) && ms > 0 && ms <= now ? ms : now - FIRST_WINDOW_MS
}

/** The root a folder belongs to: the one with the longest name that the folder's name extends with `-`. */
export const rootOf = (folder: ProjectFolder, roots: readonly ProjectFolder[]): ProjectFolder | undefined =>
  roots
    .filter(root => folder.name.startsWith(`${root.name}-`))
    .reduce<ProjectFolder | undefined>((best, root) => (best === undefined || root.name.length > best.name.length ? root : best), undefined)

/**
 * The owners with a transcript changed inside their window, each with its members, most recent first, at most
 * MAX_DREAM_AGENTS. The home folder's own project (`homeName`) takes no members: a folder under home with no memory
 * of its own most likely belongs to a project named otherwise (a worktree's main checkout), so it is left out.
 */
export const dreamPlanOf = (folders: readonly ProjectFolder[], now: number, homeName?: string): DreamGroup[] => {
  const roots = folders.filter(folder => folder.hasMemory)
  return roots
    .filter(root => root.memoryFiles > 0)
    .map(owner => {
      const members = owner.name === homeName ? [] : folders.filter(folder => !folder.hasMemory && rootOf(folder, roots) === owner)
      const newestMs = Math.max(owner.newestTranscriptMs, ...members.map(member => member.newestTranscriptMs))
      return { owner, members, sinceMs: windowStartOf(owner.lastDream, now), newestMs }
    })
    .filter(group => group.newestMs > group.sinceMs)
    .sort((a, b) => b.newestMs - a.newestMs)
    .slice(0, MAX_DREAM_AGENTS)
}

/** The shared lessons file, in `<config>`. */
export const LESSONS_FILE = 'lessons.md'

/** Its stamp, beside it: Unix seconds, the file's change time as the last lessons agent left it. */
export const LESSONS_STAMP = 'lessons.last-dream'

/** The lessons agent's name in its description and its one-line report, where a project agent has its project's. */
export const LESSONS_LABEL = 'lessons'

/** The shared lessons file as the mod read it: its change time in ms, and its stamp's text, undefined when there is none. */
export type LessonsFile = { path: string; mtimeMs: number; stamp?: string }

/**
 * Whether the lessons agent should run: the file exists and changed, in whole seconds, after its stamp. A stamp that is
 * missing, blank, not a positive number, or later than now means it is due: as with `windowStartOf`, a stamp in ms or
 * from a clock that ran fast would otherwise stop the tidy for good. Whole seconds, since the stamp has no milliseconds.
 */
export const lessonsDueOf = (file: LessonsFile | undefined, now: number): boolean => {
  if (file === undefined) return false
  const text = file.stamp?.trim() ?? ''
  const stamp = Number(text)
  if (text === '' || !Number.isFinite(stamp) || stamp <= 0 || stamp * 1_000 > now) return true
  return Math.floor(file.mtimeMs / 1_000) > stamp
}

/** A path as Claude Code names its project folder: every character other than a letter or digit becomes `-`. */
export const folderNameOf = (path: string): string => path.replace(/[^A-Za-z0-9]/g, '-')

/** A project's short name: its folder name less the home folder's name and the `-` after it, or the whole name when that would leave nothing. */
export const projectLabelOf = (ownerName: string, homeName: string): string =>
  ownerName.startsWith(`${homeName}-`) ? ownerName.slice(homeName.length + 1) : ownerName
