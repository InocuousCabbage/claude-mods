import { describe, expect, test } from 'claude-code/testing'

import type { DockRecord } from '../types'
import { actionText, initialActivity, stepActivity, type Activity, type ActivityEvent } from '../hooks/activity'
import { agoText, countsOf, durationText, groupsOf, headerText, keptAreaOf, nameOf, projectOf, rowsOf, slugOf, type Row } from '../hooks/project'
import { fileNameOf, handoffOf, livenessOf, parseRecord, zoneOf } from '../hooks/record'
import { agentOf } from './fixtures'

const REPO = 'C:/Users/X/OneDrive - Contoso Company/storefront-repo'

const sample = (over: Partial<DockRecord> = {}): DockRecord => ({
  v: 1,
  sessionId: 's1',
  continuedFrom: null,
  part: 1,
  name: 'sql-schema',
  startedAt: 1_000,
  cwd: `${REPO}/apps/customer-workspace`,
  workingCopy: REPO,
  mainCopy: REPO,
  project: { repo: 'storefront-repo', area: 'customer-workspace' },
  branch: 'agent/sql-schema',
  status: 'working',
  statusSince: 1_000,
  detail: null,
  lastAction: null,
  context: { percent: 20, threshold: 50, handoff: 'none' },
  lastDoc: null,
  git: { ahead: 0, behind: 0, dirty: 0 },
  share: false,
  updatedAt: 100_000,
  ...over,
})

describe('records', () => {
  test('parse a good record; refuse junk, half files and other versions (review focus 4)', () => {
    expect(parseRecord(JSON.stringify(sample()))?.sessionId).toBe('s1')
    expect(parseRecord('{')).toBe(null)
    expect(parseRecord('')).toBe(null)
    expect(parseRecord('null')).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), v: 2 }))).toBe(null)
    expect(parseRecord(JSON.stringify({ v: 1, sessionId: 's' }))).toBe(null)
  })

  test('refuse records the drawing could not read (M25)', () => {
    const { project: _project, ...noProject } = sample()
    expect(parseRecord(JSON.stringify(noProject))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), context: 'x' }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), context: { percent: 'a', threshold: 50 } }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), status: 'bogus' }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), statusSince: 'x' }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), project: { repo: 'r', area: null } }))?.project.repo).toBe('r')
  })

  test('refuse records whose copies or share the owner check could not read (F-M1)', () => {
    const { workingCopy: _workingCopy, ...noWorkingCopy } = sample()
    const { mainCopy: _mainCopy, ...noMainCopy } = sample()
    const { share: _share, ...noShare } = sample()
    expect(parseRecord(JSON.stringify(noWorkingCopy))).toBe(null)
    expect(parseRecord(JSON.stringify(noMainCopy))).toBe(null)
    expect(parseRecord(JSON.stringify(noShare))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), workingCopy: 5 }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), mainCopy: { path: REPO } }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), share: 'yes' }))).toBe(null)
    expect(parseRecord(JSON.stringify({ ...sample(), workingCopy: null, mainCopy: null, share: true }))).toMatchObject({ workingCopy: null, mainCopy: null, share: true })
  })

  test('the amber zone', () => {
    expect(zoneOf(39, 50)).toBe('calm')
    expect(zoneOf(40, 50)).toBe('warn')
    expect(zoneOf(50, 50)).toBe('over')
  })

  test('liveness', () => {
    const r = sample({ updatedAt: 100_000 })
    expect(livenessOf(r, 130_000)).toBe('live')
    expect(livenessOf(r, 130_001)).toBe('unresponsive')
    expect(livenessOf(r, 700_001)).toBe('gone')
    expect(livenessOf({ ...r, ended: true }, 100_000)).toBe('gone')
  })

  test('the handoff phase', () => {
    expect(handoffOf('writing', 10, 50)).toBe('writing')
    expect(handoffOf('none', 50, 50)).toBe('due')
    expect(handoffOf('none', 49, 50)).toBe('none')
  })

  test('file names', () => {
    expect(fileNameOf('abc-123')).toBe('abc-123.json')
  })
})

describe('activity', () => {
  const run = (events: ActivityEvent[]): Activity => events.reduce(stepActivity, initialActivity(0))

  test('a session starts as your turn', () => {
    expect(initialActivity(5)).toMatchObject({ status: 'your-turn', since: 5, isTurnRunning: false })
  })

  test('turn start is working; turn end is your turn', () => {
    expect(run([{ kind: 'turn-start', at: 1 }]).status).toBe('working')
    expect(run([{ kind: 'turn-start', at: 1 }, { kind: 'turn-end', at: 9 }])).toMatchObject({ status: 'your-turn', since: 9 })
  })

  test('a permission prompt needs you until the tool finishes', () => {
    const asked = run([
      { kind: 'turn-start', at: 1 },
      { kind: 'tool-start', at: 2, tool: 'Bash', action: 'Bash npm' },
      { kind: 'permission', at: 3, tool: 'Bash' },
    ])
    expect(asked).toMatchObject({ status: 'needs-you', detail: 'permission: Bash', since: 3 })
    expect(stepActivity(asked, { kind: 'tool-start', at: 4, tool: 'Read', action: 'Read a.ts' }).status).toBe('needs-you')
    expect(stepActivity(asked, { kind: 'tool-end', at: 5, tool: 'Bash', isError: false }).status).toBe('working')
  })

  test("an agent's activity is the session's activity, never its status (spec 5.1)", () => {
    const after = stepActivity(initialActivity(0), { kind: 'agent-activity', at: 5, action: 'Grep migration' })
    expect(after).toMatchObject({ status: 'your-turn', since: 0, lastActivityAt: 5, lastAction: { text: 'Grep migration', at: 5 } })
    expect(stepActivity(after, { kind: 'agent-activity', at: 6 }).lastAction).toEqual({ text: 'Grep migration', at: 5 })
    const silent = stepActivity(run([{ kind: 'turn-start', at: 0 }]), { kind: 'tick', at: 300_000 })
    expect(stepActivity(silent, { kind: 'agent-activity', at: 301_000 }).status).toBe('working')
  })

  test('the band drawing again while a permission needs you: the dialog was answered, back to working', () => {
    const asked = run([{ kind: 'turn-start', at: 1 }, { kind: 'permission', at: 2, tool: 'Bash' }])
    expect(stepActivity(asked, { kind: 'unblocked', at: 9 })).toMatchObject({ status: 'working', detail: null, since: 9 })
  })

  test('unblocked changes nothing but a permission needs-you', () => {
    const asking = run([{ kind: 'turn-start', at: 1 }, { kind: 'tool-start', at: 2, tool: 'AskUserQuestion', action: 'AskUserQuestion' }])
    expect(stepActivity(asking, { kind: 'unblocked', at: 3 })).toBe(asking)
    const working = run([{ kind: 'turn-start', at: 1 }])
    expect(stepActivity(working, { kind: 'unblocked', at: 3 })).toBe(working)
    const idle = initialActivity(0)
    expect(stepActivity(idle, { kind: 'unblocked', at: 3 })).toBe(idle)
  })

  test('a question needs you until it is answered', () => {
    const asking = run([{ kind: 'turn-start', at: 1 }, { kind: 'tool-start', at: 2, tool: 'AskUserQuestion', action: 'AskUserQuestion' }])
    expect(asking).toMatchObject({ status: 'needs-you', detail: 'question' })
    expect(stepActivity(asking, { kind: 'tool-end', at: 3, tool: 'AskUserQuestion', isError: false }).status).toBe('working')
  })

  test('stuck after 5 silent minutes in a turn, never while it needs you', () => {
    const working = run([{ kind: 'turn-start', at: 0 }])
    expect(stepActivity(working, { kind: 'tick', at: 299_999 }).status).toBe('working')
    expect(stepActivity(working, { kind: 'tick', at: 300_000 })).toMatchObject({ status: 'stuck', detail: 'no activity for 5m' })
    const waiting = stepActivity(working, { kind: 'permission', at: 1, tool: 'Bash' })
    expect(stepActivity(waiting, { kind: 'tick', at: 900_000 }).status).toBe('needs-you')
    expect(stepActivity(initialActivity(0), { kind: 'tick', at: 900_000 }).status).toBe('your-turn')
  })

  test("an agent's call ends count toward the fail streak (spec 5.1)", () => {
    const end = (at: number, isError: boolean): ActivityEvent => ({ kind: 'agent-activity', at, isError })
    const stuck = run([{ kind: 'turn-start', at: 0 }, end(1, true), end(2, true), end(3, true)])
    expect(stuck).toMatchObject({ status: 'stuck', detail: 'last 3 tool calls failed' })
    expect(run([{ kind: 'turn-start', at: 0 }, end(1, true), end(2, true), end(3, false), end(4, true)]).status).toBe('working')
    const idle = run([{ kind: 'turn-start', at: 0 }, end(1, true), end(2, true), end(3, true), { kind: 'turn-end', at: 4 }])
    expect(idle.status).toBe('your-turn')
    const after = stepActivity({ ...stuck, isTurnRunning: false }, end(5, false))
    expect(after).toMatchObject({ status: 'your-turn', detail: null, failStreak: 0 })
  })

  test('stuck after 3 failed tool calls in a row; any success clears it', () => {
    const fail = (at: number): ActivityEvent => ({ kind: 'tool-end', at, tool: 'Bash', isError: true })
    const stuck = run([{ kind: 'turn-start', at: 0 }, fail(1), fail(2), fail(3)])
    expect(stuck).toMatchObject({ status: 'stuck', detail: 'last 3 tool calls failed' })
    expect(run([{ kind: 'turn-start', at: 0 }, fail(1), fail(2), { kind: 'tool-end', at: 3, tool: 'Bash', isError: false }, fail(4)]).status).toBe('working')
    expect(stepActivity(stuck, { kind: 'tool-start', at: 5, tool: 'Read', action: 'Read a' }).status).toBe('working')
  })

  test('a step keeps a running turn alive and clears a silence stuck, not a failure stuck', () => {
    const working = run([{ kind: 'turn-start', at: 0 }, { kind: 'step', at: 180_000 }])
    expect(stepActivity(working, { kind: 'tick', at: 360_000 }).status).toBe('working')
    const silent = stepActivity(run([{ kind: 'turn-start', at: 0 }]), { kind: 'tick', at: 300_000 })
    expect(silent.status).toBe('stuck')
    expect(stepActivity(silent, { kind: 'step', at: 301_000 }).status).toBe('working')
    const fail = (at: number): ActivityEvent => ({ kind: 'tool-end', at, tool: 'Bash', isError: true })
    const failed = run([{ kind: 'turn-start', at: 0 }, fail(1), fail(2), fail(3)])
    expect(stepActivity(failed, { kind: 'step', at: 4 }).status).toBe('stuck')
  })

  test('failed tool calls never turn a waiting needs-you into stuck', () => {
    const fail = (at: number): ActivityEvent => ({ kind: 'tool-end', at, tool: 'Bash', isError: true })
    let state = run([{ kind: 'turn-start', at: 0 }, { kind: 'permission', at: 1, tool: 'Bash' }])
    state = { ...state, failStreak: 2 }
    expect(state.status).toBe('needs-you')
    const after = stepActivity(state, fail(2))
    expect(after.status).toBe('working')
    expect(after.failStreak).toBe(3)
    let s = run([{ kind: 'turn-start', at: 0 }, { kind: 'permission', at: 1, tool: 'Bash' }])
    for (const at of [2, 3, 4]) {
      const wasWaiting = s.status === 'needs-you'
      s = stepActivity(s, fail(at))
      if (wasWaiting) expect(s.status).not.toBe('stuck')
    }
    expect(stepActivity(s, fail(5)).status).toBe('stuck')
  })

  test('3 failed tool calls with nothing waiting are stuck', () => {
    const fail = (at: number): ActivityEvent => ({ kind: 'tool-end', at, tool: 'Bash', isError: true })
    expect(run([{ kind: 'turn-start', at: 0 }, fail(1), fail(2), fail(3)]).status).toBe('stuck')
  })

  test('the last action is kept', () => {
    expect(run([{ kind: 'tool-start', at: 7, tool: 'Edit', action: 'Edit schema.sql' }]).lastAction).toEqual({ text: 'Edit schema.sql', at: 7 })
  })

  test('action text', () => {
    expect(actionText('Edit', { file_path: 'C:\\r\\db\\schema.sql' })).toBe('Edit schema.sql')
    expect(actionText('Bash', { command: 'npm run build' })).toBe('Bash npm')
    expect(actionText('Grep', { pattern: 'campaign' })).toBe('Grep campaign')
    expect(actionText('mcp__product__search_crm_objects', {})).toBe('search_crm_objects')
    expect(actionText('Agent', { description: 'Explore the schema folder in depth' })).toBe('Agent Explore the schema folde')
  })
})

describe('projects and names', () => {
  test('the area is the folder after apps/packages/services/libs/workspaces, else the first folder', () => {
    expect(projectOf(`${REPO}/apps/customer-workspace/src`, REPO, REPO)).toEqual({ repo: 'storefront-repo', area: 'customer-workspace' })
    expect(projectOf(`${REPO}/Claude/workspaces/dedupe-tool`, REPO, REPO)).toEqual({ repo: 'storefront-repo', area: 'dedupe-tool' })
    expect(projectOf(`${REPO}/docs`, REPO, REPO)).toEqual({ repo: 'storefront-repo', area: 'docs' })
    expect(projectOf(REPO, REPO, REPO)).toEqual({ repo: 'storefront-repo', area: null })
  })

  test('a worktree groups under its main repo, whatever the path spelling (review focus 3)', () => {
    const wt = 'C:/Users/X/worktrees/storefront-repo/product-campaign'
    expect(projectOf(`${wt}/apps/customer-workspace`, wt, 'c:\\users\\x\\onedrive - contoso company\\storefront-repo')).toEqual({ repo: 'storefront-repo', area: 'customer-workspace' })
  })

  test('at the root of a worktree of the same repo, the area it came from is kept (F-I3)', () => {
    const wt = 'C:/Users/X/worktrees/storefront-repo/sql-schema'
    const at = { cwd: wt, workingCopy: wt, mainCopy: REPO, area: null }
    const before = { mainCopy: REPO, area: 'customer-workspace' }
    expect(keptAreaOf(at, before)).toBe('customer-workspace')
    expect(keptAreaOf({ ...at, mainCopy: 'c:\\users\\x\\onedrive - contoso company\\storefront-repo' }, before)).toBe('customer-workspace')
    expect(keptAreaOf(at, null)).toBe(null)
    expect(keptAreaOf(at, { mainCopy: 'C:/Users/X/other-repo', area: 'web' })).toBe(null)
    expect(keptAreaOf({ ...at, area: 'billing' }, before)).toBe('billing')
    expect(keptAreaOf({ cwd: REPO, workingCopy: REPO, mainCopy: REPO, area: null }, before)).toBe(null)
  })

  test('no repo: the folder name, no area (review focus 2)', () => {
    expect(projectOf('C:/Users/X/etl-work', null, null)).toEqual({ repo: 'etl-work', area: null })
  })

  test('names: override, then branch, then the first prompt, then the folder', () => {
    const base = { override: null, branch: null, firstPrompt: null, cwd: 'C:/r/apps/web' }
    expect(nameOf({ ...base, override: 'product' })).toBe('product')
    expect(nameOf({ ...base, branch: 'agent/sql-schema' })).toBe('sql-schema')
    expect(nameOf({ ...base, branch: 'main', firstPrompt: 'Stand up the SQL schema for dashboards today' })).toBe('stand-up-the-sql')
    expect(nameOf(base)).toBe('web')
  })

  test('slugs', () => {
    expect(slugOf('Build the Band!')).toBe('build-the-band')
    expect(slugOf('  ')).toBe('')
  })

  test('durations', () => {
    expect(durationText(59_000)).toBe('0m')
    expect(durationText(6 * 60_000)).toBe('6m')
    expect(durationText(3 * 3_600_000)).toBe('3h')
    expect(durationText(72 * 3_600_000)).toBe('3d')
    expect(agoText(20_000)).toBe('20s')
    expect(agoText(120_000)).toBe('2m')
  })
})

describe('rows and groups', () => {
  const now = 200_000
  const rows = (records: DockRecord[], selfId = 'me'): Row[] => rowsOf({ now, selfId, records })

  test('gone records are dropped; unresponsive ones kept and marked', () => {
    const list = rows([sample({ sessionId: 'a', updatedAt: now }), sample({ sessionId: 'b', updatedAt: now - 31_000 }), sample({ sessionId: 'c', updatedAt: now - 700_000 })])
    expect(list.map(r => [r.record.sessionId, r.isLive])).toEqual([['a', true], ['b', false]])
  })

  test('groups by repo and area; needs you, stuck, your turn, working, then unresponsive', () => {
    const groups = groupsOf(
      rows([
        sample({ sessionId: 'w', status: 'working', updatedAt: now }),
        sample({ sessionId: 'n', status: 'needs-you', updatedAt: now }),
        sample({ sessionId: 'u', status: 'needs-you', updatedAt: now - 40_000 }),
        sample({ sessionId: 's', status: 'stuck', updatedAt: now }),
        sample({ sessionId: 'y', status: 'your-turn', updatedAt: now }),
        sample({ sessionId: 'z', project: { repo: 'etl-work', area: null }, mainCopy: null, workingCopy: null, cwd: 'C:/Users/X/etl-work', updatedAt: now }),
      ]),
    )
    expect(groups.map(g => g.label)).toEqual(['etl-work', 'storefront-repo / customer-workspace'])
    expect(groups[1]?.rows.map(r => r.record.sessionId)).toEqual(['n', 's', 'y', 'w', 'u'])
  })

  test('the header counts only what is live, and only what is non-zero', () => {
    const list = rows([
      sample({ sessionId: 'n', status: 'needs-you', updatedAt: now }),
      sample({ sessionId: 's', status: 'stuck', updatedAt: now, context: { percent: 45, threshold: 50, handoff: 'none' } }),
      sample({ sessionId: 'w', updatedAt: now }),
    ])
    expect(headerText(countsOf(list))).toBe('3 · 1 needs you · 1 stuck · 1 near handoff')
    expect(headerText(countsOf(rows([sample({ updatedAt: now })])))).toBe('1')
  })

  test("the header counts the live sessions' agents that have not ended", () => {
    const list = rows([
      sample({ sessionId: 'a', updatedAt: now, agents: [agentOf(), agentOf({ id: 'b', state: 'done', endedAt: now })] }),
      sample({ sessionId: 'q', updatedAt: now - 40_000, agents: [agentOf({ id: 'c' })] }),
    ])
    expect(headerText(countsOf(list))).toBe('2 · 1 agent')
    expect(headerText(countsOf(rows([sample({ updatedAt: now, agents: [agentOf(), agentOf({ id: 'b' })] })])))).toBe('1 · 2 agents')
  })
})
