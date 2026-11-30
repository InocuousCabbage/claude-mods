import { describe, expect, test } from 'claude-code/testing'

import type { DockRecord } from '../types'
import {
  agentsOf,
  agentStateOf,
  closeAgentPermission,
  combinedOf,
  isListed,
  LINGER_MS,
  liveAgentsOf,
  mergeList,
  noteAgentActivity,
  noteAgentTool,
  openAgentPermission,
  pruneTracks,
  publishedAgentsOf,
  seedTracks,
  stepRow,
  visibleAgentsOf,
  type AgentTrack,
  type ListedAgent,
} from '../hooks/agents'
import { agentOf } from './fixtures'

const listed = (id: string, status: ListedAgent['status'], description = `task ${id}`, type = 'Explore'): ListedAgent => ({ id, description, type, status })
const track = (tracks: ReadonlyMap<string, AgentTrack>, id: string): AgentTrack => tracks.get(id) as AgentTrack

describe('agent tracks (spec 5.6)', () => {
  test('each list status maps to its state', () => {
    const statuses = ['running', 'pending', 'waiting', 'idle', 'completed', 'failed', 'killed'] as const
    const tracks = mergeList(new Map(), statuses.map(status => listed(status, status)), 10)
    expect(statuses.map(status => agentStateOf(track(tracks, status), 10).state)).toEqual(['running', 'waiting', 'waiting', 'idle', 'done', 'failed', 'killed'])
  })

  test('a new agent starts when first seen; an end is timed from when it was first seen', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'running')], 100)
    expect(track(tracks, 'a1')).toMatchObject({ startedAt: 100, endedAt: null, description: 'task a1', type: 'Explore' })
    tracks = mergeList(tracks, [listed('a1', 'completed')], 200)
    tracks = mergeList(tracks, [listed('a1', 'completed')], 300)
    expect(track(tracks, 'a1')).toMatchObject({ startedAt: 100, endedAt: 200 })
  })

  test('an agent gone from the list without an end state reads ended, from when it went', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'running')], 100)
    tracks = mergeList(tracks, [], 200)
    expect(track(tracks, 'a1')).toMatchObject({ isGone: true, endedAt: 200 })
    expect(agentStateOf(track(tracks, 'a1'), 200)).toEqual({ state: 'ended', detail: null })
  })

  test('a done agent that then leaves the list stays done', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'completed')], 100)
    tracks = mergeList(tracks, [], 200)
    expect(agentStateOf(track(tracks, 'a1'), 200).state).toBe('done')
    expect(track(tracks, 'a1').endedAt).toBe(100)
  })

  test('a message resumes an ended agent under its id: live again, its silence counted afresh', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'completed')], 100)
    tracks = mergeList(tracks, [listed('a1', 'running')], 400_000)
    expect(track(tracks, 'a1')).toMatchObject({ endedAt: null, lastActivityAt: 400_000 })
    expect(agentStateOf(track(tracks, 'a1'), 400_000).state).toBe('running')
  })

  test("mergeList preserves an agent's first non-empty description despite later renames like (resumed)", () => {
    // First listing with a meaningful description
    let tracks = mergeList(new Map(), [listed('a1', 'running', 'survive clear')], 100)
    expect(track(tracks, 'a1')).toMatchObject({ description: 'survive clear' })

    // Simulate resumed agent: the engine renames it to (resumed)
    tracks = mergeList(tracks, [listed('a1', 'running', '(resumed)')], 200)
    expect(track(tracks, 'a1')).toMatchObject({ description: 'survive clear' })
    expect(publishedAgentsOf(tracks, 200)[0]?.description).toBe('survive clear')

    // An empty-description track created by noteAgentTool takes the list's description when first listed
    let tracks2 = noteAgentTool(new Map(), 'a2', 'Read a', 50)
    expect(track(tracks2, 'a2')).toMatchObject({ description: '' })
    tracks2 = mergeList(tracks2, [listed('a2', 'running', 'find migrations')], 100)
    expect(track(tracks2, 'a2')).toMatchObject({ description: 'find migrations' })
    expect(publishedAgentsOf(tracks2, 100)[0]?.description).toBe('find migrations')
  })

  test('pruning keeps an ended agent the list still names, so it never comes back as new', () => {
    let tracks = pruneTracks(mergeList(new Map(), [listed('a1', 'completed')], 0), 10 * LINGER_MS)
    expect(tracks.has('a1')).toBe(true)
    tracks = pruneTracks(mergeList(tracks, [listed('a1', 'completed')], 10 * LINGER_MS), 10 * LINGER_MS)
    expect(track(tracks, 'a1').endedAt).toBe(0)
    expect(publishedAgentsOf(tracks, 10 * LINGER_MS)).toEqual([])
    expect(pruneTracks(mergeList(tracks, [], 10 * LINGER_MS), 10 * LINGER_MS).has('a1')).toBe(false)
  })

  test('pruning drops a loop the list never named after 60 quiet seconds', () => {
    const tracks = noteAgentTool(new Map(), 'wf1', 'Read a.ts', 0)
    expect(pruneTracks(tracks, LINGER_MS).has('wf1')).toBe(true)
    expect(pruneTracks(tracks, LINGER_MS + 1).has('wf1')).toBe(false)
  })

  test("an agent's calls count, including one made before the list named it", () => {
    let tracks = noteAgentTool(new Map(), 'a1', 'Grep migration', 50)
    expect(isListed(tracks, 'a1')).toBe(false)
    tracks = mergeList(tracks, [listed('a1', 'running')], 100)
    tracks = noteAgentTool(tracks, 'a1', 'Read schema.sql', 150)
    expect(isListed(tracks, 'a1')).toBe(true)
    expect(track(tracks, 'a1')).toMatchObject({ startedAt: 50, tools: 2, lastAction: { text: 'Read schema.sql', at: 150 } })
  })

  test('a running agent silent for 5 minutes is stuck; activity clears it; a waiting one is never stuck', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'running'), listed('a2', 'waiting')], 0)
    expect(agentStateOf(track(tracks, 'a1'), 299_999).state).toBe('running')
    expect(agentStateOf(track(tracks, 'a1'), 300_000)).toEqual({ state: 'stuck', detail: 'no activity for 5m' })
    expect(agentStateOf(track(tracks, 'a2'), 900_000).state).toBe('waiting')
    tracks = noteAgentActivity(tracks, 'a1', 300_500)
    expect(agentStateOf(track(tracks, 'a1'), 301_000).state).toBe('running')
  })

  test('a permission dialog needs you and never turns into stuck; closing it returns the list state', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'running')], 0)
    tracks = openAgentPermission(tracks, 'a1', 'Bash', 1)
    expect(agentStateOf(track(tracks, 'a1'), 900_000)).toEqual({ state: 'needs-you', detail: 'permission: Bash' })
    tracks = closeAgentPermission(tracks, 'a1')
    expect(agentStateOf(track(tracks, 'a1'), 2)).toEqual({ state: 'running', detail: null })
    expect(closeAgentPermission(tracks, 'nobody').has('nobody')).toBe(false)
  })
})

describe('published agents (spec 3, 5.6)', () => {
  test('only listed agents; live ones by start, then ended ones newest end first; ended ones for 60 s', () => {
    let tracks = noteAgentTool(new Map(), 'wf1', 'Read a', 0)
    tracks = mergeList(tracks, [listed('b', 'running'), listed('old', 'completed')], 10)
    tracks = mergeList(tracks, [listed('a', 'running'), listed('b', 'running'), listed('old', 'completed'), listed('new', 'failed')], 20)
    expect(publishedAgentsOf(tracks, 20).map(agent => agent.id)).toEqual(['b', 'a', 'new', 'old'])
    expect(publishedAgentsOf(tracks, 10 + LINGER_MS).map(agent => agent.id)).toEqual(['b', 'a', 'new', 'old'])
    expect(publishedAgentsOf(tracks, 11 + LINGER_MS).map(agent => agent.id)).toEqual(['b', 'a', 'new'])
  })

  test('at most 20, live first; a description is cut to 60, and an empty one is the type', () => {
    const list = Array.from({ length: 25 }, (_, n) => listed(`a${String(n).padStart(2, '0')}`, n < 3 ? 'completed' : 'running', 'x'.repeat(70)))
    const agents = publishedAgentsOf(mergeList(new Map(), list, 0), 0)
    expect(agents).toHaveLength(20)
    expect(agents.every(agent => agent.endedAt === null)).toBe(true)
    expect(agents[0]?.description).toHaveLength(60)
    const blank = publishedAgentsOf(mergeList(new Map(), [listed('blank', 'running', '  ', 'code-reviewer')], 0), 0)
    expect(blank[0]?.description).toBe('code-reviewer')
  })

  test('the published shape', () => {
    let tracks = mergeList(new Map(), [listed('a1', 'running', 'find migrations')], 100)
    tracks = noteAgentTool(tracks, 'a1', 'Grep migration', 150)
    expect(publishedAgentsOf(tracks, 200)).toEqual([agentOf({ startedAt: 100, tools: 1, lastAction: { text: 'Grep migration', at: 150 } })])
  })

  test("a reload's seed keeps start, tools and last action once the list names the agent again", () => {
    const seeded = seedTracks([agentOf({ startedAt: 5, tools: 7, lastAction: { text: 'Read a', at: 6 } })], 1_000)
    expect(publishedAgentsOf(seeded, 1_000)).toEqual([])
    const tracks = mergeList(seeded, [listed('a1', 'running', 'find migrations')], 1_000)
    expect(publishedAgentsOf(tracks, 1_000)).toEqual([agentOf({ startedAt: 5, tools: 7, lastAction: { text: 'Read a', at: 6 } })])
  })
})

describe('reading agents from a record (spec 3, review focus 4)', () => {
  test('a record without agents has none; bad entries are skipped and good ones kept', () => {
    expect(agentsOf({} as DockRecord)).toEqual([])
    expect(agentsOf({ agents: 'x' } as unknown as DockRecord)).toEqual([])
    const good = agentOf()
    const entries = [good, null, 'x', { ...good, id: 5 }, { ...good, state: 'bogus' }, { ...good, tools: '3' }, { id: 'b', description: 'd', state: 'done', startedAt: 1, tools: 0 }]
    expect(agentsOf({ agents: entries } as unknown as DockRecord)).toEqual([
      good,
      { id: 'b', description: 'd', type: '', state: 'done', startedAt: 1, endedAt: null, tools: 0, lastAction: null, detail: null },
    ])
  })

  test('an ended agent is visible until 60 s after it ended, by the reader clock; the live count leaves it out', () => {
    const record = { agents: [agentOf({ id: 'live' }), agentOf({ id: 'end', state: 'done', endedAt: 1_000 })] } as unknown as DockRecord
    expect(visibleAgentsOf(record, 1_000 + LINGER_MS).map(agent => agent.id)).toEqual(['live', 'end'])
    expect(visibleAgentsOf(record, 1_001 + LINGER_MS).map(agent => agent.id)).toEqual(['live'])
    expect(liveAgentsOf(record).map(agent => agent.id)).toEqual(['live'])
  })
})

describe("the row's combined status (spec 5.1)", () => {
  const yourTurn = { status: 'your-turn' as const, detail: null, since: 0 }

  test('your turn with an agent running or waiting reads working; an idle or ended one does not', () => {
    for (const state of ['running', 'waiting'] as const) expect(combinedOf(yourTurn, [agentOf({ state })])).toEqual({ status: 'working', detail: null, isMain: false })
    for (const state of ['idle', 'done', 'failed', 'killed', 'ended'] as const) expect(combinedOf(yourTurn, [agentOf({ state })]).status).toBe('your-turn')
  })

  test("an agent's needs-you or stuck outranks the main loop's working, and names the agent", () => {
    const working = { status: 'working' as const, detail: null }
    expect(combinedOf(working, [agentOf({ state: 'needs-you', detail: 'permission: Bash', description: 'check indexes' })])).toEqual({ status: 'needs-you', detail: 'permission: Bash (check indexes)', isMain: false })
    expect(combinedOf(working, [agentOf({ state: 'stuck', detail: 'no activity for 5m' })]).detail).toBe('no activity for 5m (find migrations)')
  })

  test("the main loop wins a tie; once its dialog closes, the agent's shows (review focus 5)", () => {
    const agent = agentOf({ state: 'needs-you', detail: 'permission: Bash' })
    expect(combinedOf({ status: 'needs-you', detail: 'question' }, [agent])).toEqual({ status: 'needs-you', detail: 'question', isMain: true })
    expect(combinedOf({ status: 'working', detail: null }, [agent])).toMatchObject({ status: 'needs-you', detail: 'permission: Bash (find migrations)' })
  })

  test('since moves only on a change: to the main loop time when it changed last, else to the reading', () => {
    const first = stepRow(null, yourTurn, [], 50)
    expect(first).toEqual({ status: 'your-turn', detail: null, since: 0 })
    const busy = stepRow(first, yourTurn, [agentOf()], 100)
    expect(busy).toEqual({ status: 'working', detail: null, since: 100 })
    expect(stepRow(busy, { status: 'working', detail: null, since: 150 }, [agentOf()], 160)).toBe(busy)
    expect(stepRow(busy, yourTurn, [agentOf({ state: 'done' })], 200)).toEqual({ status: 'your-turn', detail: null, since: 200 })
    expect(stepRow(first, { status: 'working', detail: null, since: 70 }, [], 80)).toEqual({ status: 'working', detail: null, since: 70 })
  })
})
