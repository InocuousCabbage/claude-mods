/** Path helpers over plain strings. Windows paths compare case-insensitively. */

const DRIVE = /^[A-Za-z]:/

/** Forward slashes, single separators, no trailing slash (a bare drive root keeps its slash). */
export const normPath = (path: string): string => {
  const s = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  return s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s) ? s.slice(0, -1) : s
}

/** The form two paths are compared in: normalized, and lowercased when it is a Windows path. */
export const pathKey = (path: string): string => {
  const s = normPath(path)
  return DRIVE.test(s) ? s.toLowerCase() : s
}

export const isAbsolute = (path: string): boolean => {
  const s = normPath(path)
  return /^[A-Za-z]:\//.test(s) || s.startsWith('/')
}

export const joinPath = (...parts: readonly string[]): string => normPath(parts.filter(part => part !== '').join('/'))

/** The parent folder; a drive root and '/' are their own parent. */
export const dirOf = (path: string): string => {
  const s = normPath(path)
  const cut = s.lastIndexOf('/')
  if (cut < 0) return ''
  const head = s.slice(0, cut)
  if (head === '') return '/'
  return /^[A-Za-z]:$/.test(head) ? `${head}/` : head
}

export const baseOf = (path: string): string => {
  const s = normPath(path)
  return s.slice(s.lastIndexOf('/') + 1)
}

/** Resolves '.' and '..' segments; '..' never climbs above the root. */
export const resolveDots = (path: string): string => {
  const s = normPath(path)
  const head = /^([A-Za-z]:)?\//.exec(s)?.[0] ?? ''
  const out: string[] = []
  for (const segment of s.slice(head.length).split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(segment)
  }
  return head + out.join('/')
}

/** True when `child` is `root` or lies inside it. */
export const isInside = (child: string, root: string): boolean => {
  const c = pathKey(child)
  const r = pathKey(root)
  return c === r || c.startsWith(r.endsWith('/') ? r : `${r}/`)
}

/** `child` relative to `root`: '' when equal, null when outside. */
export const relOf = (child: string, root: string): string | null => {
  if (!isInside(child, root)) return null
  const c = normPath(child)
  const r = normPath(root)
  if (c.length === r.length) return ''
  return c.slice(r.endsWith('/') ? r.length : r.length + 1)
}
