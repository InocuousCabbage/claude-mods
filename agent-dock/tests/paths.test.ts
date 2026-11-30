import { describe, expect, test } from 'claude-code/testing'

import { baseOf, dirOf, isAbsolute, isInside, joinPath, normPath, pathKey, relOf, resolveDots } from '../hooks/paths'

describe('paths', () => {
  test('normalizes Windows and POSIX spellings', () => {
    expect(normPath('C:\\Users\\X\\OneDrive - Contoso Company\\repo\\')).toBe('C:/Users/X/OneDrive - Contoso Company/repo')
    expect(normPath('C:/')).toBe('C:/')
    expect(normPath('/a//b/')).toBe('/a/b')
  })

  test('compares Windows paths case-insensitively, spaces and all', () => {
    expect(pathKey('c:\\Users\\X')).toBe(pathKey('C:/users/x'))
    expect(isInside('c:/users/x/OneDrive - Contoso Company/repo/apps', 'C:\\Users\\X\\onedrive - contoso company\\Repo')).toBe(true)
    expect(isInside('C:/Users/X/repo-2/a', 'C:/Users/X/repo')).toBe(false)
  })

  test('relative, parent, base, absolute, join', () => {
    expect(relOf('C:/r/apps/web', 'c:/R')).toBe('apps/web')
    expect(relOf('C:/r', 'C:/r')).toBe('')
    expect(relOf('C:/other', 'C:/r')).toBe(null)
    expect(dirOf('C:/r/apps')).toBe('C:/r')
    expect(dirOf('C:/r')).toBe('C:/')
    expect(dirOf('C:/')).toBe('C:/')
    expect(dirOf('/a')).toBe('/')
    expect(baseOf('C:/r/apps/web')).toBe('web')
    expect(isAbsolute('C:\\r')).toBe(true)
    expect(isAbsolute('/r')).toBe(true)
    expect(isAbsolute('handoffs/x.md')).toBe(false)
    expect(joinPath('C:/r', 'handoffs', 'x.md')).toBe('C:/r/handoffs/x.md')
  })

  test('resolves dots without climbing past the root', () => {
    expect(resolveDots('C:/r/a/../../b/./c.md')).toBe('C:/b/c.md')
    expect(resolveDots('C:/../../x')).toBe('C:/x')
    expect(resolveDots('/a/../b')).toBe('/b')
  })
})
