import { describe, expect, test } from 'claude-code/testing'

import {
  chooseDocPath,
  contextFilesFrom,
  coverageNote,
  dateOf,
  defaultDocPath,
  docWithExchanges,
  EXCHANGE_TEXT_LIMIT,
  exchangesSection,
  foldersUp,
  forkPrompt,
  isContextName,
  keptExchanges,
  parseForkReply,
  projectRootOf,
  resumePrompt,
  slugOf,
  suffixed,
} from '../hooks/handoff'

const R = 'C:/r'

describe('finding context files', () => {
  test('folders from cwd up to the root, innermost first', () => {
    expect(foldersUp('C:/r/apps/web', R)).toEqual(['C:/r/apps/web', 'C:/r/apps', 'C:/r'])
    expect(foldersUp('C:/r', R)).toEqual(['C:/r'])
    expect(foldersUp('D:/elsewhere', R)).toEqual(['D:/elsewhere'])
  })

  test('which names count', () => {
    expect(isContextName('CONTEXT.md')).toBe(true)
    expect(isContextName('agents.md')).toBe(true)
    expect(isContextName('ARCHITECTURE-v2.md')).toBe(true)
    expect(isContextName('README.md')).toBe(false)
    expect(isContextName('architecture.txt')).toBe(false)
  })

  test('context files come outermost first, sorted within a folder', () => {
    const files = contextFilesFrom([
      { folder: 'C:/r/apps/web', names: ['CONTEXT.md', 'index.ts'] },
      { folder: 'C:/r/apps', names: [] },
      { folder: 'C:/r', names: ['CLAUDE.md', 'README.md', 'ARCHITECTURE-v2.md', 'agents.md'] },
    ])
    expect(files).toEqual(['C:/r/ARCHITECTURE-v2.md', 'C:/r/CLAUDE.md', 'C:/r/agents.md', 'C:/r/apps/web/CONTEXT.md'])
  })

  test('the project root is the innermost folder holding CLAUDE.md or CONTEXT.md', () => {
    expect(projectRootOf(['C:/r/CLAUDE.md', 'C:/r/apps/web/CONTEXT.md'], R)).toBe('C:/r/apps/web')
    expect(projectRootOf(['C:/r/CLAUDE.md', 'C:/r/apps/web/AGENTS.md'], R)).toBe('C:/r')
    expect(projectRootOf([], R)).toBe('C:/r')
  })
})

describe('names and dates', () => {
  test('slugs are 2-4 kebab words', () => {
    expect(slugOf('Build the Band, please now!')).toBe('build-the-band-please')
    expect(slugOf('  ')).toBe('session')
  })

  test('dates are YYYY-MM-DD', () => {
    expect(dateOf(Date.UTC(2026, 9, 7, 15))).toBe('2026-10-07')
  })

  test('the default doc path', () => {
    expect(defaultDocPath('C:/r/apps/web', '2026-10-07', 'SQL schema')).toBe('C:/r/apps/web/handoffs/HANDOFF-2026-10-07-sql-schema.md')
  })
})

describe('the fork', () => {
  test('the prompt carries the rules, the date, the default path and the sections', () => {
    const prompt = forkPrompt({
      date: '2026-10-07',
      repoRoot: R,
      projectRoot: 'C:/r/apps/web',
      rules: [{ path: 'C:/r/apps/web/CONTEXT.md', text: 'Handoffs go in docs/handoffs/.' }],
    })
    expect(prompt).toContain('<file path="C:/r/apps/web/CONTEXT.md">\nHandoffs go in docs/handoffs/.\n</file>')
    expect(prompt).toContain('Today is 2026-10-07. The repository root is C:/r.')
    expect(prompt).toContain('C:/r/apps/web/handoffs/HANDOFF-2026-10-07-<topic>.md')
    expect(prompt).toContain('## Next steps')
    expect(prompt).toContain('Reply with JSON only')
  })

  test('the prompt asks what waits on the person, and says the exchanges are added only when they are', () => {
    const args = { date: '2026-10-07', repoRoot: R, projectRoot: R, rules: [] }
    const appended = 'context-meter adds the last exchanges with the person word for word after your document'
    expect(forkPrompt({ ...args, appendsExchanges: true })).toContain(appended)
    expect(forkPrompt({ ...args, appendsExchanges: false })).not.toContain(appended)
    expect(forkPrompt({ ...args, appendsExchanges: false })).toContain(
      'In "Where things stand", say what the person was last asked or told to do and has not yet answered or done.',
    )
  })

  test('the prompt says so when there are no rule files', () => {
    expect(forkPrompt({ date: '2026-10-07', repoRoot: R, projectRoot: R, rules: [] })).toContain('No CLAUDE.md or CONTEXT.md files were found.')
  })

  test('rule text is cut to 40,000 characters', () => {
    const prompt = forkPrompt({ date: 'd', repoRoot: R, projectRoot: R, rules: [{ path: 'C:/r/CLAUDE.md', text: 'x'.repeat(50_000) }] })
    expect(prompt).not.toContain('x'.repeat(40_001))
    expect(prompt).toContain('x'.repeat(40_000))
  })

  test('the reply parses with or without a fence', () => {
    expect(parseForkReply('{"path":"C:/r/h.md","topic":"t","markdown":"# H"}')).toEqual({ path: 'C:/r/h.md', topic: 't', markdown: '# H' })
    expect(parseForkReply('Here:\n```json\n{"markdown":"# H"}\n```')).toEqual({ markdown: '# H' })
  })

  test('a reply with no markdown, or no JSON, is refused', () => {
    expect(parseForkReply('sorry, I cannot')).toBe(null)
    expect(parseForkReply('{"path":"C:/r/h.md"}')).toBe(null)
    expect(parseForkReply('{"markdown":"   "}')).toBe(null)
    expect(parseForkReply('{bad json}')).toBe(null)
  })
})

describe('the last exchanges', () => {
  const PUBLISH = { prompt: 'Should we publish?', reply: '## 1. Publish\nYes, but hold the triggers.' }
  const WEBHOOK = { prompt: 'how do I make the webhook?', reply: '1. In Teams, open **⋯ → Workflows**.\n2. Set "Who can trigger" to `Anyone`.' }

  test('the last two are kept, oldest first; a turn with neither prompt nor reply is skipped', () => {
    let kept = keptExchanges([], 'q1', 'a1')
    kept = keptExchanges(kept, 'q2', 'a2')
    kept = keptExchanges(kept, '', '')
    kept = keptExchanges(kept, 'q3', '')
    expect(kept).toEqual([
      { prompt: 'q2', reply: 'a2' },
      { prompt: 'q3', reply: '' },
    ])
  })

  test('with none, there is no section and the doc is left as the fork wrote it', () => {
    expect(exchangesSection([])).toBe('')
    expect(docWithExchanges('# H\n', [])).toBe('# H\n')
  })

  test('the section follows the doc, each text fenced word for word, oldest first', () => {
    const doc = docWithExchanges('# H\n\n## Open questions\n- none', [PUBLISH, WEBHOOK])
    expect(doc).toStartWith('# H\n\n## Open questions\n- none\n\n## Last exchanges, word for word\n')
    expect(doc).toContain('the prompt each of the last 2 turns began with, and the agent\'s final reply')
    expect(doc).toContain('### Exchange 1: the prompt\n\n```\nShould we publish?\n```')
    expect(doc).toContain('### Exchange 1: the reply\n\n```markdown\n## 1. Publish\nYes, but hold the triggers.\n```')
    expect(doc).toContain('### Exchange 2, the last before the handoff: the prompt\n\n```\nhow do I make the webhook?\n```')
    expect(doc).toContain(`### Exchange 2, the last before the handoff: the reply\n\n\`\`\`markdown\n${WEBHOOK.reply}\n\`\`\``)
    expect(doc.indexOf(PUBLISH.prompt)).toBeLessThan(doc.indexOf(WEBHOOK.prompt))
    expect(doc).toEndWith('```\n')
  })

  test('one exchange is the last turn', () => {
    expect(exchangesSection([WEBHOOK])).toContain('the prompt the last turn began with, and the agent\'s final reply')
    expect(exchangesSection([WEBHOOK])).toContain('### Exchange 1, the last before the handoff: the prompt')
  })

  test('a fence is longer than any run of backticks inside it', () => {
    const section = exchangesSection([{ prompt: 'run it', reply: 'Run:\n```bash\nls\n```\nDone.' }])
    expect(section).toContain('````markdown\nRun:\n```bash\nls\n```\nDone.\n````')
  })

  test('a missing prompt or reply is said in words', () => {
    const section = exchangesSection([{ prompt: '', reply: 'carried on' }, { prompt: 'stop', reply: '' }])
    expect(section).toContain('### Exchange 1: the prompt\n\n(none: the turn began without a typed prompt)')
    expect(section).toContain('### Exchange 2, the last before the handoff: the reply\n\n(none: the turn ended without a visible reply)')
  })

  test(`a text over ${EXCHANGE_TEXT_LIMIT} characters is cut, and the cut is said`, () => {
    const section = exchangesSection([{ prompt: 'p', reply: 'x'.repeat(EXCHANGE_TEXT_LIMIT + 5) }])
    expect(section).toContain(`\`\`\`markdown\n${'x'.repeat(EXCHANGE_TEXT_LIMIT)}\n\`\`\`\n\n(cut here: 5 more characters left out)`)
    expect(section).not.toContain('x'.repeat(EXCHANGE_TEXT_LIMIT + 1))
  })
})

describe('choosing the doc path', () => {
  const base = { repoRoot: R, projectRoot: 'C:/r/apps/web', date: '2026-10-07' }

  test('the fork path is used when it is a .md file inside the repo', () => {
    expect(chooseDocPath({ ...base, proposed: 'C:/r/docs/h.md' })).toBe('C:/r/docs/h.md')
    expect(chooseDocPath({ ...base, proposed: 'notes/h.md' })).toBe('C:/r/apps/web/notes/h.md')
  })

  test('anything else falls back to the default', () => {
    const fallback = 'C:/r/apps/web/handoffs/HANDOFF-2026-10-07-session.md'
    expect(chooseDocPath({ ...base, proposed: 'C:/Windows/evil.md' })).toBe(fallback)
    expect(chooseDocPath({ ...base, proposed: 'C:/r/../evil.md' })).toBe(fallback)
    expect(chooseDocPath({ ...base, proposed: 'C:/r/h.txt' })).toBe(fallback)
    expect(chooseDocPath({ ...base })).toBe(fallback)
    expect(chooseDocPath({ ...base, topic: 'Build the Band!' })).toBe('C:/r/apps/web/handoffs/HANDOFF-2026-10-07-build-the-band.md')
  })

  test('never under .git or .claude, in any case, and never named like a context file (F-M7)', () => {
    const fallback = 'C:/r/apps/web/handoffs/HANDOFF-2026-10-07-session.md'
    const refused = [
      'C:/r/.git/h.md',
      'C:/r/.Git/info/h.md',
      'C:/r/.claude/commands/handoff.md',
      'C:/r/apps/web/.CLAUDE/agents/x.md',
      '.claude/commands/x.md',
      'C:/r/CLAUDE.md',
      'C:/r/apps/web/context.md',
      'C:/r/docs/AGENTS.md',
      'C:/r/docs/HANDOFF.md',
      'C:/r/DESIGN.md',
      'C:/r/docs/Architecture-v3.md',
      'notes/CLAUDE.md',
    ]
    for (const proposed of refused) expect(chooseDocPath({ ...base, proposed })).toBe(fallback)
  })

  test('names and folders that only look alike are still used', () => {
    expect(chooseDocPath({ ...base, proposed: 'C:/r/.github/notes.md' })).toBe('C:/r/.github/notes.md')
    expect(chooseDocPath({ ...base, proposed: 'C:/r/docs/claude-notes.md' })).toBe('C:/r/docs/claude-notes.md')
    expect(chooseDocPath({ ...base, proposed: 'C:/r/docs/handoffs/HANDOFF-2026-10-07-x.md' })).toBe('C:/r/docs/handoffs/HANDOFF-2026-10-07-x.md')
  })

  test('a taken path gets -2, -3, …', () => {
    expect(suffixed('C:/r/h.md', 1)).toBe('C:/r/h.md')
    expect(suffixed('C:/r/h.md', 2)).toBe('C:/r/h-2.md')
    expect(suffixed('C:/r/h.MD', 3)).toBe('C:/r/h-3.MD')
  })
})

describe('the resume prompt', () => {
  test('lists the context files except CLAUDE.md and the doc itself', () => {
    const doc = 'C:/r/apps/web/handoffs/H.md'
    const prompt = resumePrompt(doc, ['C:/r/CLAUDE.md', 'C:/r/apps/web/CONTEXT.md', doc])
    expect(prompt).toBe(
      `Continue the work from the handoff at ${doc}. First read it, then read these project context files:\n- C:/r/apps/web/CONTEXT.md\nThen give me a 3-line status and carry on with the next step it lists.`,
    )
  })

  test('with nothing else to read', () => {
    expect(resumePrompt('C:/u/handoffs/H.md', ['C:/u/CLAUDE.md'])).toBe(
      'Continue the work from the handoff at C:/u/handoffs/H.md. First read it.\nThen give me a 3-line status and carry on with the next step it lists.',
    )
  })

  test('with the last exchanges in the doc: show again what waits on me, then ask its open questions as ones I can answer', () => {
    expect(resumePrompt('C:/u/handoffs/H.md', ['C:/u/CLAUDE.md'], true)).toBe(
      'Continue the work from the handoff at C:/u/handoffs/H.md. First read it.\n' +
        'Its last section holds our last exchanges word for word. The /clear took them off my screen, so I may not have read your last reply: ' +
        'if it asked me anything or gave me steps to follow, show me those parts again first, word for word.\n' +
        'Then give me a 3-line status and carry on with the next step it lists, unless your last reply was waiting on my answer. ' +
        'In that case, after the status, ask me each open question again as one I can answer (with the AskUserQuestion tool, if you have it), and wait for my answers.',
    )
  })
})

describe('coverage of the last turn', () => {
  const EX = [
    { prompt: 'q1', reply: 'a1' },
    { prompt: 'can we move on?', reply: '' },
  ]

  test('forkPrompt asks for lastPrompt', () => {
    expect(forkPrompt({ date: 'd', repoRoot: R, projectRoot: R, rules: [] })).toContain('"lastPrompt"')
  })

  test('parseForkReply reads lastPrompt', () => {
    expect(parseForkReply('{"markdown":"m","lastPrompt":"q2"}')?.lastPrompt).toBe('q2')
  })

  test('no note when the fork saw the last prompt', () => {
    expect(coverageNote(EX, 'can we move on?', 's')).toBe('')
  })

  test('whitespace and length differences raise no note', () => {
    const long = 'line one\n\nline two ' + 'x'.repeat(300)
    const seen = long.replace(/\s+/g, ' ').slice(0, 200)
    expect(coverageNote([{ prompt: long, reply: 'r' }], seen, 's')).toBe('')
  })

  test('a note when the fork saw an older prompt', () => {
    const note = coverageNote(EX, 'q1', 'session-9')
    expect(note).toContain('this handoff may not cover the last turn')
    expect(note).toContain('«q1»')
    expect(note).toContain('«can we move on?»')
    expect(note).toContain('ended without a reply')
    expect(note).toContain('session-9')
  })

  test('a reply without lastPrompt adds no note', () => {
    expect(coverageNote(EX, undefined, 's')).toBe('')
  })

  test('forkPrompt asks for the last message before this request, whatever sent it', () => {
    const prompt = forkPrompt({ date: 'd', repoRoot: R, projectRoot: R, rules: [] })
    expect(prompt).toContain('before this request')
    expect(prompt).toContain('task notification')
  })

  test('a fork that names its own handoff request raises no note', () => {
    expect(coverageNote(EX, 'Write a handoff document so a fresh Claude session, with no memory', 's')).toBe('')
  })

  test('a prompt that matches no kept turn raises no note', () => {
    expect(coverageNote(EX, '<task-notification> agent finished', 's')).toBe('')
  })

  test('a trailing ellipsis on the last prompt raises no note', () => {
    const long = 'please re-run the match for the lead metrics ' + 'y'.repeat(300)
    const ex = [{ prompt: 'q1', reply: 'a1' }, { prompt: long, reply: '' }]
    expect(coverageNote(ex, long.slice(0, 150) + '…', 's')).toBe('')
    expect(coverageNote(ex, long.slice(0, 150) + '...', 's')).toBe('')
  })

  test('a trailing ellipsis on an older prompt still raises the note', () => {
    const older = 'continue the work from the handoff at C:/handoffs/HANDOFF-x.md ' + 'z'.repeat(300)
    const ex = [{ prompt: older, reply: 'a1' }, { prompt: 'can we move on?', reply: '' }]
    expect(coverageNote(ex, older.slice(0, 150) + '…', 's')).toContain('this handoff may not cover the last turn')
  })

  test('no exchanges, no note', () => {
    expect(coverageNote([], undefined, 's')).toBe('')
  })

  test('the note goes first', () => {
    expect(docWithExchanges('# Doc', [], '> note')).toBe('> note\n\n# Doc')
  })
})
