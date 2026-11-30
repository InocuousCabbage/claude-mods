import type { DockRecord } from '../types'
import { joinPath } from './paths'

/** The status folder under a home folder: `<home>/.claude/agent-dock/sessions`. */
export const statusDirOf = (home: string): string => joinPath(home, '.claude', 'agent-dock', 'sessions')

/** One `.json` file of the status folder, with its record, or null for one that is not a whole v1 record. */
export type Listed = { path: string; record: DockRecord | null }

/** A file name the dock may delete: a session id's file (ids are UUIDs), so nothing else ever reaches `cmd.exe`. */
export const isPlainFileName = (name: string): boolean => /^[A-Za-z0-9-]+\.json$/.test(name)

/** The mod API has no delete: a host command removes the file. */
export const removeArgv = (path: string): string[] =>
  /^[A-Za-z]:/.test(path) ? ['cmd.exe', '/d', '/c', 'del', '/f', '/q', path.replace(/\//g, '\\')] : ['rm', '-f', path]
