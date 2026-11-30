export type MeterPhase = 'none' | 'queued' | 'writing' | 'failed' | 'done'

/** One turn of the main conversation: the prompt it began with and the agent's final visible reply. */
export type Exchange = { prompt: string; reply: string }

declare module 'claude-code' {
  interface PluginState {
    'context-meter': {
      percent: number
      threshold: number
      phase: MeterPhase
      reason: string
      lastDoc: string
      /** The last turns, oldest first, kept for the handoff doc; a /clear starts them over. */
      exchanges: Exchange[]
    }
  }
}
