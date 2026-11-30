import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { ListedAgent } from '../hooks/agents'
import { agentOf, BAND, DIR, dockWorld, recordOf, SESSION } from './fixtures'

const T0 = 100_000
const A1: ListedAgent = { id: 'a1', description: 'find migrations', type: 'Explore', status: 'running' }
/** A tool call made in an agent's loop: its events carry the agent's id. */
const agentCall = (tool: string, input: Record<string, unknown>, agentId: string, id = 'toolu_a') => ({ tool, ...input, tool_use_id: id, agentId }) as never

/**
 * Permission dialogs that stay up until the test answers them, by the command each call runs. A test's `$.tool.call`
 * raises the call's `tool.check` inside it, as a live session does (probe 2), and puts an `ask` to the test's
 * `classic.PermissionRequest`; once that allows, the tool runs and the call ends.
 */
function heldDialogs(on: On): { answer: (command: string) => void } {
  const open = new Map<string, () => void>()
  on('classic.PermissionRequest', ($, e) => {
    const { command } = e.tool_input as { command: string }
    return new Promise(resolve => open.set(command, () => resolve({ decision: { behavior: 'allow' } }))) as never
  })
  return {
    answer: command => {
      const release = open.get(command)
      if (release === undefined) throw new Error(`no permission dialog is open for ${command}`)
      release()
    },
  }
}

describe('subagents in the status file (spec 5.6)', () => {
  test('a listed agent is published, and its own calls count', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(2_000)
    await $.tool.call(agentCall('Grep', { pattern: 'migration' }, 'a1'))
    await clock.advance(2_000)

    expect(world.record('me')?.agents).toEqual([agentOf({ startedAt: T0, tools: 1, lastAction: { text: 'Grep migration', at: T0 + 2_000 } })])
    expect(world.record('me')).toMatchObject({ status: 'working', lastAction: { text: 'Grep migration' } })
  })

  test('your turn with a running agent reads working; once it is done the row is your turn again, though its calls ran', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.record('me')).toMatchObject({ status: 'working', statusSince: T0 })

    await $.tool.call(agentCall('Read', { file_path: 'C:/r/a.ts' }, 'a1'))
    world.agents = [{ ...A1, status: 'completed' }]
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ status: 'your-turn', statusSince: T0 + 2_000, detail: null })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'done', endedAt: T0 + 2_000 })
  })

  test('an idle teammate does not make the row working', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [{ ...A1, status: 'idle', type: 'teammate' }]
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.record('me')).toMatchObject({ status: 'your-turn' })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'idle' })
  })

  test('an agent gone from the list reads ended for 60 s, then goes', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.agents = []
    await clock.advance(2_000)
    expect(world.record('me')?.agents).toMatchObject([{ id: 'a1', state: 'ended', endedAt: T0 + 2_000 }])

    await clock.advance(60_000)
    expect(world.record('me')?.agents).toHaveLength(1)
    await clock.advance(2_000)
    expect(world.record('me')?.agents).toEqual([])
  })

  test("an agent's permission dialog marks the agent and the row; its call's end clears both", async ($, on) => {
    const world = dockWorld(on)
    const dialogs = heldDialogs(on)
    world.agents = [{ ...A1, description: 'check indexes' }]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    const call = $.tool.call(agentCall('Bash', { command: 'psql' }, 'a1'))
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash (check indexes)' })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'needs-you', detail: 'permission: Bash' })

    dialogs.answer('psql')
    await call
    await clock.advance(1)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'running', detail: null })
  })

  test('an ask from a loop the list does not name marks the main loop, as before', async ($, on) => {
    const world = dockWorld(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    await $.tool.check({ tool: 'Bash', input: { command: 'npm ci' }, tool_use_id: 'toolu_w', agentId: 'wf1' })
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })
    expect(world.record('me')?.agents).toEqual([])
  })

  test('a running agent silent for 5 minutes is stuck, and the row says which; a streamed chunk clears it', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await clock.advance(302_000)
    expect(world.record('me')).toMatchObject({ status: 'stuck', detail: 'no activity for 5m (find migrations)' })

    for await (const chunk of $.turn.step({ turnId: 's1', index: 0, model: 'claude', messageCount: 1, agentId: 'a1' })) void chunk
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
  })

  test("a foreground agent's activity keeps the waiting main turn from stuck", async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    for (let minute = 1; minute <= 6; minute += 1) {
      await clock.advance(60_000)
      await $.tool.call(agentCall('Read', { file_path: 'C:/r/a.ts' }, 'a1', `toolu_${minute}`))
    }
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
  })

  test("a reload takes back each listed agent's start, tools and last action from its own file", async ($, on) => {
    const own = recordOf({ sessionId: 'me', startedAt: 1_000, updatedAt: T0 - 1_000, agents: [agentOf({ startedAt: 5_000, tools: 7, lastAction: { text: 'Read a.ts', at: 6_000 } })] })
    const world = dockWorld(on, { files: { [`${DIR}/me.json`]: JSON.stringify(own) } })
    world.agents = [A1]
    mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    expect(world.record('me')?.agents).toMatchObject([{ id: 'a1', startedAt: 5_000, tools: 7, lastAction: { text: 'Read a.ts', at: 6_000 } }])
  })

  test('a /clear while an agent runs keeps its line under the new id (review focus 2)', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.tool.call(agentCall('Read', { file_path: 'C:/r/a.ts' }, 'a1'))
    world.sessionId = 'me-2'
    await $.session.end({ reason: 'clear', sessionId: 'me', resume: {} } as never)
    await clock.advance(2_000)
    expect(world.record('me')).toBe(null)
    expect(world.record('me-2')).toMatchObject({ status: 'working' })
    expect(world.record('me-2')?.agents).toMatchObject([{ id: 'a1', state: 'running', startedAt: T0, tools: 1 }])
  })

  test("an agent's dialog answered after 5 minutes is not stuck (spec 5.6)", async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    await $.tool.check({ tool: 'Bash', input: { command: 'psql' }, tool_use_id: 'toolu_a', agentId: 'a1' })
    await clock.advance(2_600)
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'needs-you' })

    await clock.advance(400_000)
    const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface: 'terminal' })
    await clock.advance(1_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'running' })
    await band.unmount()
  })

  test("a foreground agent's dialog answered after 5 minutes does not leave the main loop stuck", async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    world.checkDecision = 'ask'
    await $.tool.check({ tool: 'Bash', input: { command: 'psql' }, tool_use_id: 'toolu_a', agentId: 'a1' })
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you' })

    await clock.advance(400_000)
    const band = await $.ui.mount({ ...BAND, plugin: 'agent-dock', surface: 'terminal' })
    await clock.advance(1_000)
    expect(world.record('me')).toMatchObject({ status: 'working', detail: null })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'running' })
    await band.unmount()
  })

  test("two asks on one agent: when the first call ends, the second's dialog is marked again", async ($, on) => {
    const world = dockWorld(on)
    const dialogs = heldDialogs(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.checkDecision = 'ask'
    const first = $.tool.call(agentCall('Bash', { command: 'psql' }, 'a1', 'toolu_x'))
    const second = $.tool.call(agentCall('Bash', { command: 'make' }, 'a1', 'toolu_y'))
    await clock.advance(2_600)
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'needs-you' })

    dialogs.answer('psql')
    await first
    await clock.advance(1)
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'running' })
    await clock.advance(3_000)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash (find migrations)' })
    expect(world.record('me')?.agents?.[0]).toMatchObject({ state: 'needs-you', detail: 'permission: Bash' })
    dialogs.answer('make')
    await second
  })

  test("two asks on the main loop: when the first call ends, the second's dialog is marked again", async ($, on) => {
    const world = dockWorld(on)
    const dialogs = heldDialogs(on)
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't1' })
    world.checkDecision = 'ask'
    const first = $.tool.call({ tool: 'Bash', command: 'psql', tool_use_id: 'toolu_x' } as never)
    const second = $.tool.call({ tool: 'Bash', command: 'make', tool_use_id: 'toolu_y' } as never)
    await clock.advance(2_600)
    expect(world.record('me')).toMatchObject({ status: 'needs-you' })

    dialogs.answer('psql')
    await first
    await clock.advance(1)
    expect(world.record('me')).toMatchObject({ status: 'working' })
    await clock.advance(3_000)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'permission: Bash' })
    dialogs.answer('make')
    await second
  })

  test('three failed calls from a listed agent make the row stuck', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.failingTools.add('Bash')
    for (const n of [1, 2, 3]) await $.tool.call(agentCall('Bash', { command: `false ${n}` }, 'a1', `toolu_${n}`))
    await clock.advance(1)
    expect(world.record('me')).toMatchObject({ status: 'stuck', detail: 'last 3 tool calls failed' })
  })

  test("an agent's AskUserQuestion is the main loop's question", async ($, on) => {
    const world = dockWorld(on)
    let release: () => void = () => {}
    world.toolGate = new Promise<void>(resolve => (release = resolve))
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    const pending = $.tool.call(agentCall('AskUserQuestion', { questions: [] }, 'a1', 'toolu_q'))
    await clock.advance(2_000)
    expect(world.record('me')).toMatchObject({ status: 'needs-you', detail: 'question' })
    release()
    await pending
  })

  test('$.agent.list() failing keeps the last list, and is logged once', async ($, on) => {
    const world = dockWorld(on)
    world.agents = [A1]
    const clock = mock.clock(on, { now: T0 })
    await $.session.start(SESSION)
    world.isAgentListDown = true
    await clock.advance(6_000)
    expect(world.record('me')?.agents).toMatchObject([{ id: 'a1', state: 'running' }])
    expect(world.uiLogs).toMatchObject([{ to: 'debug', text: expect.stringMatching(/^agent list failed: /) }])
  })
})
