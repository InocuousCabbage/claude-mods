import type { AgentInfo, AgentStatus } from 'claude-code'

import type { DockAgent, DockAgentState, DockRecord, DockStatus } from '../types'
import { STUCK_SILENCE_MS } from './activity'

/** An ended agent is published, and drawn, for this long after it ended (spec 5.6). */
export const LINGER_MS = 60_000

/** At most this many agents go in a status file. */
export const MAX_AGENTS = 20

/** A description is cut to this many characters. */
export const DESCRIPTION_CHARS = 60

/** States after which an agent does nothing more, unless a message resumes it. */
export const ENDED_STATES: readonly DockAgentState[] = ['done', 'failed', 'killed', 'ended']

const AGENT_STATES: readonly string[] = ['running', 'waiting', 'idle', 'needs-you', 'stuck', 'done', 'failed', 'killed', 'ended']

/** The fields of a `$.agent.list()` entry the dock uses. */
export type ListedAgent = Pick<AgentInfo, 'id' | 'description' | 'type' | 'status'>

/** What this session knows of one of its agents: the list's word for it, and what its own events showed. */
export type AgentTrack = {
  id: string
  description: string
  type: string
  /** The list's latest status for it; null while the list has never named it (a Workflow's agent, or one just spawned). */
  status: AgentStatus | null
  /** Set once the list stops naming an agent it named. */
  isGone: boolean
  startedAt: number
  endedAt: number | null
  tools: number
  lastAction: { text: string; at: number } | null
  lastActivityAt: number
  /** The tool whose permission dialog is up for this agent; null when none is. */
  permission: string | null
}

const LIST_STATE: Record<AgentStatus, DockAgentState> = {
  running: 'running',
  pending: 'waiting',
  waiting: 'waiting',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  killed: 'killed',
}

const isEndStatus = (status: AgentStatus | null): boolean => status === 'completed' || status === 'failed' || status === 'killed'

export const newTrack = (id: string, at: number): AgentTrack => ({
  id,
  description: '',
  type: '',
  status: null,
  isGone: false,
  startedAt: at,
  endedAt: null,
  tools: 0,
  lastAction: null,
  lastActivityAt: at,
  permission: null,
})

/** True once the list has named the agent: only then does it get a line, and its asks mark it rather than the main loop. */
export const isListed = (tracks: ReadonlyMap<string, AgentTrack>, id: string): boolean => (tracks.get(id)?.status ?? null) !== null

const fromList = (track: AgentTrack, agent: ListedAgent, at: number): AgentTrack => {
  const isEnded = isEndStatus(agent.status)
  // A message can resume an ended agent under its id: it is live again, its silence counted from now.
  const isResumed = !isEnded && track.endedAt !== null
  return {
    ...track,
    // Keep the first non-empty description the list gave; the engine renames a resumed agent (resumed)
    description: track.description !== '' ? track.description : agent.description,
    type: agent.type,
    status: agent.status,
    isGone: false,
    endedAt: isEnded ? (track.endedAt ?? at) : null,
    lastActivityAt: isResumed ? at : track.lastActivityAt,
  }
}

/** Folds one reading of `$.agent.list()` into the tracks: new agents, state changes, ends, resumes and agents gone from the list. */
export const mergeList = (tracks: ReadonlyMap<string, AgentTrack>, list: readonly ListedAgent[], at: number): Map<string, AgentTrack> => {
  const listed = new Map(list.map(agent => [agent.id, agent] as const))
  const next = new Map<string, AgentTrack>()
  for (const [id, track] of tracks) {
    const agent = listed.get(id)
    if (agent !== undefined) next.set(id, fromList(track, agent, at))
    // Named before and gone now: it ended, whether or not the list showed how.
    else if (track.status !== null && !track.isGone) next.set(id, { ...track, isGone: true, endedAt: track.endedAt ?? at })
    else next.set(id, track)
  }
  for (const agent of list) if (!next.has(agent.id)) next.set(agent.id, fromList(newTrack(agent.id, at), agent, at))
  return next
}

/**
 * Drops what no line will show again: an agent gone from the list and ended more than LINGER_MS ago, and a loop the
 * list never named, quiet for as long. An ended agent the list still names is kept, so it never comes back as new.
 */
export const pruneTracks = (tracks: ReadonlyMap<string, AgentTrack>, at: number): Map<string, AgentTrack> =>
  new Map(
    [...tracks].filter(([, track]) =>
      track.status === null ? at - track.lastActivityAt <= LINGER_MS : !(track.isGone && track.endedAt !== null && at - track.endedAt > LINGER_MS),
    ),
  )

const touch = (tracks: ReadonlyMap<string, AgentTrack>, id: string, at: number, change: (track: AgentTrack) => AgentTrack): Map<string, AgentTrack> =>
  new Map(tracks).set(id, change(tracks.get(id) ?? newTrack(id, at)))

/** A tool call the agent's loop started. */
export const noteAgentTool = (tracks: ReadonlyMap<string, AgentTrack>, id: string, action: string, at: number): Map<string, AgentTrack> =>
  touch(tracks, id, at, track => ({ ...track, tools: track.tools + 1, lastAction: { text: action, at }, lastActivityAt: at }))

/** Anything else the agent's loop did: a call ending, a streamed chunk. */
export const noteAgentActivity = (tracks: ReadonlyMap<string, AgentTrack>, id: string, at: number): Map<string, AgentTrack> =>
  touch(tracks, id, at, track => ({ ...track, lastActivityAt: at }))

/** A permission dialog for one of the agent's calls is up. */
export const openAgentPermission = (tracks: ReadonlyMap<string, AgentTrack>, id: string, tool: string, at: number): Map<string, AgentTrack> =>
  touch(tracks, id, at, track => ({ ...track, permission: tool, lastActivityAt: at }))

/** The agent's dialog is answered, or its call ended. An agent the session no longer tracks is left alone. */
export const closeAgentPermission = (tracks: ReadonlyMap<string, AgentTrack>, id: string): Map<string, AgentTrack> => {
  const track = tracks.get(id)
  return track === undefined ? new Map(tracks) : new Map(tracks).set(id, { ...track, permission: null })
}

const STUCK_DETAIL = `no activity for ${Math.floor(STUCK_SILENCE_MS / 60_000)}m`

/** The state the dock publishes for an agent at `at` (spec 5.6), with its detail. */
export const agentStateOf = (track: AgentTrack, at: number): { state: DockAgentState; detail: string | null } => {
  if (track.status === null) return { state: 'running', detail: null }
  if (isEndStatus(track.status)) return { state: LIST_STATE[track.status], detail: null }
  if (track.isGone) return { state: 'ended', detail: null }
  if (track.permission !== null) return { state: 'needs-you', detail: `permission: ${track.permission}` }
  if (track.status === 'running' && at - track.lastActivityAt >= STUCK_SILENCE_MS) return { state: 'stuck', detail: STUCK_DETAIL }
  return { state: LIST_STATE[track.status], detail: null }
}

/** The agents this session publishes at `at` (spec 3, 5.6): ones the list named, ended ones for LINGER_MS, live ones first. */
export const publishedAgentsOf = (tracks: ReadonlyMap<string, AgentTrack>, at: number): DockAgent[] => {
  const agents = [...tracks.values()]
    .filter(track => track.status !== null && (track.endedAt === null || at - track.endedAt <= LINGER_MS))
    .map((track): DockAgent => {
      const { state, detail } = agentStateOf(track, at)
      const description = (track.description.trim() === '' ? track.type : track.description).slice(0, DESCRIPTION_CHARS)
      return { id: track.id, description, type: track.type, state, startedAt: track.startedAt, endedAt: track.endedAt, tools: track.tools, lastAction: track.lastAction, detail }
    })
  const live = agents.filter(agent => agent.endedAt === null).sort((a, b) => a.startedAt - b.startedAt)
  const ended = agents.filter(agent => agent.endedAt !== null).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  return [...live, ...ended].slice(0, MAX_AGENTS)
}

/** Tracks for the agents a session's own file held: a reload keeps their start, tools and last action once the list names them again. */
export const seedTracks = (agents: readonly DockAgent[], at: number): Map<string, AgentTrack> =>
  new Map(
    agents.map(agent => [
      agent.id,
      { ...newTrack(agent.id, at), description: agent.description, type: agent.type, startedAt: agent.startedAt, endedAt: agent.endedAt, tools: agent.tools, lastAction: agent.lastAction },
    ]),
  )

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'

const actionOf = (value: unknown): { text: string; at: number } | null =>
  isObject(value) && typeof value.text === 'string' && typeof value.at === 'number' ? { text: value.text, at: value.at } : null

/**
 * A record's agent entries as a reader can draw them. An entry without a string id, description and state, or a
 * numeric startedAt and tools, or with an unknown state, is skipped; the rest are filled in (spec 3).
 */
export const agentsOf = (record: DockRecord): DockAgent[] => {
  const agents: unknown = (record as { agents?: unknown }).agents
  if (!Array.isArray(agents)) return []
  return agents.flatMap((value: unknown): DockAgent[] => {
    if (!isObject(value)) return []
    const { id, description, type, state, startedAt, endedAt, tools, lastAction, detail } = value
    if (typeof id !== 'string' || typeof description !== 'string' || typeof state !== 'string' || !AGENT_STATES.includes(state)) return []
    if (typeof startedAt !== 'number' || typeof tools !== 'number') return []
    return [
      {
        id,
        description,
        type: typeof type === 'string' ? type : '',
        state: state as DockAgentState,
        startedAt,
        endedAt: typeof endedAt === 'number' ? endedAt : null,
        tools,
        lastAction: actionOf(lastAction),
        detail: typeof detail === 'string' ? detail : null,
      },
    ]
  })
}

/** The agents a reader draws at `now`: an ended one until LINGER_MS after its `endedAt` (spec 3). */
export const visibleAgentsOf = (record: DockRecord, now: number): DockAgent[] =>
  agentsOf(record).filter(agent => agent.endedAt === null || now - agent.endedAt <= LINGER_MS)

/** The agents that have not ended: what the header counts. */
export const liveAgentsOf = (record: DockRecord): DockAgent[] => agentsOf(record).filter(agent => !ENDED_STATES.includes(agent.state))

/** A row's status, its detail, and when it took them (spec 5.1). */
export type RowStatus = { status: DockStatus; detail: string | null; since: number }

const ROW_RANK: Record<DockStatus, number> = { 'needs-you': 0, stuck: 1, working: 2, 'your-turn': 3 }

const rowStatusOf = (state: DockAgentState): DockStatus | null =>
  state === 'needs-you' ? 'needs-you' : state === 'stuck' ? 'stuck' : state === 'running' || state === 'waiting' ? 'working' : null

/**
 * The most urgent of the main loop's status and its agents' states (spec 5.1). The main loop wins a tie, and an
 * agent that sets the row lends it its detail, with its description in brackets.
 */
export const combinedOf = (
  main: { status: DockStatus; detail: string | null },
  agents: readonly DockAgent[],
): { status: DockStatus; detail: string | null; isMain: boolean } => {
  let best = { status: main.status, detail: main.detail, isMain: true }
  for (const agent of agents) {
    const status = rowStatusOf(agent.state)
    if (status === null || ROW_RANK[status] >= ROW_RANK[best.status]) continue
    best = { status, detail: agent.detail === null ? null : `${agent.detail} (${agent.description})`, isMain: false }
  }
  return best
}

/**
 * The row after this reading. `since` moves only when the status or its detail changes: to the main loop's own time
 * when the main loop changed last, else to `at` (an agent started, ended or asked).
 */
export const stepRow = (
  prev: RowStatus | null,
  main: { status: DockStatus; detail: string | null; since: number },
  agents: readonly DockAgent[],
  at: number,
): RowStatus => {
  const next = combinedOf(main, agents)
  if (prev !== null && prev.status === next.status && prev.detail === next.detail) return prev
  return { status: next.status, detail: next.detail, since: next.isMain && (prev === null || main.since > prev.since) ? main.since : at }
}
