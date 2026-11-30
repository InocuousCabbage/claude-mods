import { describe, expect, test } from 'claude-code/testing'

import { bandText, barOf, barWidthFor, noteOf, thresholdOf, zoneOf } from '../hooks/meter'

describe('meter', () => {
  test('zones around a 50% threshold', () => {
    expect(zoneOf(39, 50)).toBe('calm')
    expect(zoneOf(40, 50)).toBe('warn')
    expect(zoneOf(49, 50)).toBe('warn')
    expect(zoneOf(50, 50)).toBe('over')
    expect(zoneOf(80, 50)).toBe('over')
  })

  test('the threshold option is a whole number from 5 to 95, else 50', () => {
    expect(thresholdOf(60)).toBe(60)
    expect(thresholdOf(62.6)).toBe(63)
    expect(thresholdOf(2)).toBe(5)
    expect(thresholdOf(120)).toBe(95)
    expect(thresholdOf(undefined)).toBe(50)
    expect(thresholdOf('')).toBe(50)
    expect(thresholdOf('abc')).toBe(50)
  })

  test('the bar fills against the threshold and never overflows', () => {
    expect(barOf(0, 50, 10)).toBe('░░░░░░░░░░')
    expect(barOf(25, 50, 10)).toBe('█████░░░░░')
    expect(barOf(50, 50, 10)).toBe('██████████')
    expect(barOf(90, 50, 10)).toBe('██████████')
  })

  test('the bar is 14 cells when there is room and never under 4', () => {
    expect(barWidthFor(100)).toBe(14)
    expect(barWidthFor(72)).toBe(6)
    expect(barWidthFor(40)).toBe(4)
  })

  test('the note says the phase while a handoff runs, else the zone', () => {
    expect(noteOf('calm', 'none', '', '')).toBe('')
    expect(noteOf('warn', 'none', '', '')).toBe('handoff soon')
    expect(noteOf('over', 'none', '', '')).toBe('past limit')
    expect(noteOf('over', 'queued', '', '')).toBe('handoff queued')
    expect(noteOf('over', 'writing', '', '')).toBe('writing handoff…')
    expect(noteOf('over', 'failed', 'api-error', '')).toBe('handoff failed: api-error')
    expect(noteOf('calm', 'done', '', 'C:/r/handoffs/H.md')).toBe('continued from C:/r/handoffs/H.md')
  })

  test('nothing to fork says how to get past it', () => {
    expect(noteOf('over', 'failed', 'nothing-to-fork', '')).toBe(
      'handoff failed: resumed session has no reply yet; send any message, then r',
    )
  })

  test('band text', () => {
    expect(bandText(31, 50, 10, '')).toBe('ctx ██████░░░░ 31% / 50%')
    expect(bandText(44, 50, 10, 'handoff soon')).toBe('ctx █████████░ 44% / 50%  · handoff soon')
  })
})
