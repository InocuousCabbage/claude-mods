import { describe, expect, test } from 'claude-code/testing'

import { dreamPlanOf, FIRST_WINDOW_MS, folderNameOf, lessonsDueOf, MAX_DREAM_AGENTS, projectLabelOf, rootOf, windowStartOf } from '../hooks/dreamplan'
import type { DreamGroup, LessonsFile, ProjectFolder } from '../hooks/dreamplan'

const NOW = Date.UTC(2026, 9, 12, 16)
const HOUR = 3_600_000
const PROJECTS = 'C:/Users/X/.claude/projects'

const folder = (name: string, fields: Partial<ProjectFolder> = {}): ProjectFolder => ({
  name,
  path: `${PROJECTS}/${name}`,
  hasMemory: false,
  memoryFiles: 0,
  newestTranscriptMs: 0,
  ...fields,
})
const owner = (name: string, fields: Partial<ProjectFolder> = {}): ProjectFolder => folder(name, { hasMemory: true, memoryFiles: 3, ...fields })
const shape = (plan: DreamGroup[]) => plan.map(group => [group.owner.name, group.members.map(member => member.name)])

describe('the dream plan (spec 4.7)', () => {
  test('a member goes to the longest root its name extends', () => {
    const etlWork = owner('C--Users-X-etl-work')
    const storefront = owner('C--Users-X-etl-work-storefront-repo')
    const workspace = folder('C--Users-X-etl-work-storefront-repo-apps-ws', { newestTranscriptMs: NOW - HOUR })
    expect(rootOf(workspace, [etlWork, storefront])).toBe(storefront)
    expect(shape(dreamPlanOf([etlWork, storefront, workspace], NOW))).toEqual([['C--Users-X-etl-work-storefront-repo', ['C--Users-X-etl-work-storefront-repo-apps-ws']]])
  })

  test('a sibling folder that extends a root\'s name, with no memory folder, counts as its member (accepted in the spec)', () => {
    const etlWork = owner('C--Users-X-etl-work')
    const old = folder('C--Users-X-etl-work-old', { newestTranscriptMs: NOW - HOUR })
    expect(shape(dreamPlanOf([etlWork, old], NOW))).toEqual([['C--Users-X-etl-work', ['C--Users-X-etl-work-old']]])
  })

  test('a root with an empty memory folder is no owner; it and its members are skipped and do not fall to the home folder\'s project', () => {
    const home = owner('C--Users-X', { newestTranscriptMs: NOW - 30 * 24 * HOUR })
    const trial = folder('C--Users-X-scratch-dock-trial', { hasMemory: true, memoryFiles: 0, newestTranscriptMs: NOW - HOUR })
    const web = folder('C--Users-X-scratch-dock-trial-apps-web', { newestTranscriptMs: NOW - HOUR })
    expect(rootOf(web, [home, trial])).toBe(trial)
    expect(dreamPlanOf([home, trial, web], NOW)).toEqual([])
  })

  test("the home folder's project takes no members: a folder under home with no memory of its own is skipped", () => {
    // E.g. a worktree's sessions, whose memory Claude Code keeps with the main checkout, elsewhere by name.
    const worktree = folder('C--Users-X-worktrees-mods-feature', { newestTranscriptMs: NOW - HOUR })
    expect(dreamPlanOf([owner('C--Users-X', { newestTranscriptMs: NOW - 30 * 24 * HOUR }), worktree], NOW, 'C--Users-X')).toEqual([])
    expect(shape(dreamPlanOf([owner('C--Users-X', { newestTranscriptMs: NOW - HOUR }), worktree], NOW, 'C--Users-X'))).toEqual([['C--Users-X', []]])
    expect(shape(dreamPlanOf([owner('C--Users-X-a'), folder('C--Users-X-a-sub', { newestTranscriptMs: NOW - HOUR })], NOW, 'C--Users-X'))).toEqual([
      ['C--Users-X-a', ['C--Users-X-a-sub']],
    ])
  })

  test('a folder that is neither root nor member is skipped', () => {
    expect(dreamPlanOf([folder('D--elsewhere', { newestTranscriptMs: NOW - HOUR })], NOW)).toEqual([])
  })

  test('the window comes from .last-dream, also with its trailing newline, else 7 days back', () => {
    expect(windowStartOf('1785173503', NOW)).toBe(1_785_173_503_000)
    expect(windowStartOf('1785173503\n', NOW)).toBe(1_785_173_503_000)
    expect(windowStartOf(String(NOW / 1_000), NOW)).toBe(NOW)
    for (const unusable of [undefined, '', 'yesterday', '0', '-5']) expect(windowStartOf(unusable, NOW)).toBe(NOW - FIRST_WINDOW_MS)
  })

  test('a .last-dream later than now is unusable, so a stamp in ms or a fast clock does not stop the dream for good', () => {
    for (const future of [String(NOW / 1_000 + 60), String(NOW)]) expect(windowStartOf(future, NOW)).toBe(NOW - FIRST_WINDOW_MS)
  })

  test('an owner is dreamed only when a transcript changed inside its window', () => {
    const lastDream = String((NOW - 2 * HOUR) / 1_000)
    expect(dreamPlanOf([owner('C--Users-X-a', { lastDream, newestTranscriptMs: NOW - 3 * HOUR })], NOW)).toEqual([])
    const plan = dreamPlanOf([owner('C--Users-X-a', { lastDream, newestTranscriptMs: NOW - HOUR })], NOW)
    expect(plan.map(group => [group.sinceMs, group.newestMs])).toEqual([[NOW - 2 * HOUR, NOW - HOUR]])
    expect(dreamPlanOf([owner('C--Users-X-b', { newestTranscriptMs: NOW - FIRST_WINDOW_MS - HOUR })], NOW)).toEqual([])
  })

  test("a member's new transcript counts for its owner", () => {
    const plan = dreamPlanOf([owner('C--Users-X-a', { newestTranscriptMs: NOW - 30 * 24 * HOUR }), folder('C--Users-X-a-sub', { newestTranscriptMs: NOW - HOUR })], NOW)
    expect(shape(plan)).toEqual([['C--Users-X-a', ['C--Users-X-a-sub']]])
    expect(plan[0]?.newestMs).toBe(NOW - HOUR)
  })

  test('most recent first, at most 8', () => {
    const owners = Array.from({ length: 10 }, (_, i) => owner(`C--Users-X-p${i}`, { newestTranscriptMs: NOW - (10 - i) * HOUR }))
    const plan = dreamPlanOf(owners, NOW)
    expect(MAX_DREAM_AGENTS).toBe(8)
    expect(plan.map(group => group.owner.name)).toEqual(['p9', 'p8', 'p7', 'p6', 'p5', 'p4', 'p3', 'p2'].map(p => `C--Users-X-${p}`))
  })

  test("the folder name of a path, and the project's short name", () => {
    expect(folderNameOf('C:/Users/X')).toBe('C--Users-X')
    expect(folderNameOf('C:\\Users\\JaneSmith\\OneDrive - Contoso Company\\claude-mods')).toBe('C--Users-JaneSmith-OneDrive---Contoso-Company-claude-mods')
    expect(projectLabelOf('C--Users-X-OneDrive---Contoso-Company-etl-work', 'C--Users-X')).toBe('OneDrive---Contoso-Company-etl-work')
    expect(projectLabelOf('C--Users-X', 'C--Users-X')).toBe('C--Users-X')
    expect(projectLabelOf('D--elsewhere', 'C--Users-X')).toBe('D--elsewhere')
  })
})

describe('the lessons file (lessons design 3.7)', () => {
  const S = 1_785_173_503
  const NOW = (S + 3_600) * 1_000
  const file = (fields: Partial<LessonsFile> = {}): LessonsFile => ({ path: 'C:/Users/X/.claude/lessons.md', mtimeMs: S * 1_000 + 412, ...fields })

  test('no file: not due', () => expect(lessonsDueOf(undefined, NOW)).toBe(false))

  test('no stamp, a blank one, or one that does not parse: due', () => {
    expect(lessonsDueOf(file(), NOW)).toBe(true)
    expect(lessonsDueOf(file({ stamp: '' }), NOW)).toBe(true)
    expect(lessonsDueOf(file({ stamp: 'soon' }), NOW)).toBe(true)
  })

  test("the stamp in whole seconds, with a newline, matches the file's time in ms: not due", () =>
    expect(lessonsDueOf(file({ stamp: `${S}\n` }), NOW)).toBe(false))

  test('changed a second or more after the stamp: due', () => expect(lessonsDueOf(file({ stamp: `${S - 1}` }), NOW)).toBe(true))

  test('a stamp later than the file, but not than now: not due', () => expect(lessonsDueOf(file({ stamp: `${S + 60}` }), NOW)).toBe(false))

  test('a stamp later than now, as one in ms or from a fast clock would be, is unusable: due, so the tidy is never stopped for good', () => {
    expect(lessonsDueOf(file({ stamp: `${S * 1_000}` }), NOW)).toBe(true)
    expect(lessonsDueOf(file({ stamp: `${S + 7_200}` }), NOW)).toBe(true)
  })
})
