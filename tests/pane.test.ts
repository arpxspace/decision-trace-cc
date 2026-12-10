// The pane: drawing the rounds, the keys, the screens over the list, and a
// branch made from it.
import type { On, SessionMessage } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { Item, Overlay, PaneState, Round, Trace, ViewProps } from '../types'
import { tracePath } from '../hooks/files'
import type { Act } from '../hooks/pane'
import { blocks, onKey, pressed, resolve } from '../hooks/pane'
import { printable } from '../hooks/text'
import { HOME, ok, wire, World } from './fake'

const at = '2026-12-10T10:00:00.000Z'

const done = { state: 'done' as const, attempt: 1, at }

const it = (title: string, mark: Item['mark'], extra: Partial<Item> = {}): Item => ({
  title,
  quote: `${title}?`,
  kind: 'proposal',
  options: [],
  mark,
  ...extra,
})

const r = (n: number, title: string, items: Item[], extra: Partial<Round> = {}): Round => ({
  n,
  prompt: `message ${n}`,
  reply: '',
  ended: true,
  at,
  title,
  items,
  list: done,
  judge: items.length > 0 ? done : { state: 'idle', attempt: 0 },
  next: `message ${n + 1}`,
  ...extra,
})

function mockup(): Trace {
  return {
    version: 1,
    session_id: 's1',
    folder: '/w/crm',
    rounds: [
      r(1, 'List the decisions in a pasted reply.', []),
      r(2, 'Write a prompt that lists the decisions in a text.', [it('Save the prompt as a memory', 'rejected')]),
      r(3, 'Plan a pane that lists the rounds of a session.', [
        it('Keep the tree beside the round list, or replace it', 'approved', { kind: 'choice', options: ['keep', 'replace'], picked: 'replace it, keep branching' }),
        it('Mark an unanswered decision ✗ at the next message', 'approved'),
        it('Clone decision-trace-cc to ~/Documents/work/decision-trace-cc', 'approved'),
      ], {
        checkpoint: { cut: 'row-7', prompt: 'message 3', prompt_number: 3, repo: '/w/crm', commit: 'abc123def4567890', at },
        reply: 'Here is the plan for the pane.\n\nKeep the tree beside the round list, or replace it?',
      }),
      r(4, 'Rewrite the decision titles in ACE style.', [it('Use the ACE-style titles and the 7 rules', 'rejected')]),
      r(5, '', [], { list: { state: 'running', attempt: 1, at }, next: undefined }),
    ],
  }
}

describe('pane keys', () => {
  function pane(trace: Trace | null = mockup(), extra: Partial<ViewProps> = {}) {
    const props: ViewProps = {
      data: { session: 's1', path: '/p', trace, branches: {} },
      isOwn: true,
      error: '',
      overlay: null,
      goTo: null,
      columns: 72,
      rows: 30,
      ...extra,
    }
    let local: PaneState | null = null
    const view = () => resolve(props, local, props.columns, props.rows)
    return {
      key(k: string): { acts: Act[]; taken: boolean } {
        const out = onKey(view(), k)
        local = out.local
        return out
      },
      press(k: string): Act[] {
        const out = pressed(view(), k)
        local = out.local
        return out.acts
      },
      overlay(o: Overlay | null) {
        props.overlay = o
      },
      text(): string {
        return blocks(view())
          .flatMap(b => ('press' in b ? b.lines : [b.line]))
          .map(l => printable(l.map(s => s.text).join('')))
          .join('\n')
      },
    }
  }

  test('a blank line sits under the above line, and the below line sits one blank line under the last row', () => {
    const lines = pane().text().split('\n').map(l => l.trimEnd())
    const above = lines.indexOf('   ▲ 2 above')
    expect(lines[above + 1]).toBe('')
    expect(lines[above + 2]).toBe('  3 ▾ Plan a pane that lists the rounds of a session.')
    const last = lines.indexOf('› 5 … Haiku is listing this round.')
    expect(lines.slice(last + 1, last + 3)).toEqual(['', '   ▼ 0 below'])
    const rule = lines.findIndex(l => l.startsWith(' ──'))
    expect(rule).toBeGreaterThan(last + 3)
    expect(lines.slice(last + 3, rule).every(l => l === '')).toBe(true)
    expect(lines).toHaveLength(30)
  })

  test('the window slides as the cursor moves past its edge', () => {
    const p = pane()
    p.key('g')
    let text = p.text()
    expect(text).toContain('› 1 · List the decisions in a pasted reply.')
    expect(text).toContain('   ▲ 0 above')
    expect(text).toContain('   ▼ 2 below')
    expect(text).not.toContain('Rewrite the decision titles')
    for (let i = 0; i < 6; i++) {
      p.key('j')
    }
    text = p.text()
    expect(text).toContain('› 4 ▾ Rewrite the decision titles in ACE style.')
    expect(text).toContain('   ▲ 1 above')
    expect(text).toContain('   ▼ 1 below')
    expect(text).not.toContain('List the decisions in a pasted reply.')
  })

  test('keys move the cursor, and the lines below say what is under it', () => {
    const p = pane()
    p.key('k')
    let text = p.text()
    expect(text).toContain('›     ✗ Use the ACE-style titles and the 7 rules')
    expect(text).toContain('✗ turned down, or not answered · a proposal')
    expect(text).toContain('"Use the ACE-style titles and the 7 rules?"')
    expect(text).not.toContain('click for keys')
    p.key('g')
    text = p.text()
    expect(text).toContain('› 1 · List the decisions in a pasted reply.')
    expect(text).toContain('Round 1 · ')
    expect(text).toContain('Your message: message 1')
    p.key('.')
    expect(p.text()).toContain('› 5 … Haiku is listing this round.')
  })

  test('a choice shows what the user picked, in the lines below too', () => {
    const p = pane()
    for (let i = 0; i < 5; i++) {
      p.key('k')
    }
    const text = p.text()
    expect(text).toContain('›     ✓ Keep the tree beside the round list, or replace it')
    expect(text).toContain('✓ you answered · a choice: keep · replace')
  })

  test('space folds a round; a round with no decisions does not open', () => {
    const p = pane()
    p.key('g')
    p.key('j')
    p.key('space')
    let text = p.text()
    expect(text).toContain('› 2 ▾ Write a prompt that lists the decisions in a text.')
    expect(text).toContain('      ✗ Save the prompt as a memory')
    p.key('space')
    text = p.text()
    expect(text).toContain('› 2 ▸ Write a prompt')
    expect(text).not.toContain('Save the prompt as a memory')
    p.key('k')
    p.key('space')
    expect(p.text()).toContain('› 1 · List the decisions in a pasted reply.')
  })

  test('enter is left for the button under the cursor', () => {
    const p = pane()
    expect(p.key('return')).toEqual({ acts: [], taken: false, local: expect.anything() })
  })

  test('b asks to branch from the round under the cursor; y makes it and n cancels', () => {
    const p = pane()
    for (let i = 0; i < 6; i++) {
      p.key('k')
    }
    expect(p.text()).toContain('› 3 ▾ Plan a pane')
    expect(p.key('b').acts).toEqual([{ type: 'branch', session: 's1', round: 3, focus: false }])
    p.overlay({ kind: 'confirm', title: 'Create a branch?', body: ['Branch from: round 3'], hint: 'y creates it · n cancels', plan: { session: 's1', round: 3, focus: false } })
    expect(p.text()).toContain('Create a branch?')
    expect(p.key('y').acts).toEqual([{ type: 'create' }])
    expect(p.key('n').acts).toEqual([{ type: 'close' }])
  })

  test('a notice closes on any key, enter too', () => {
    const p = pane()
    p.overlay({ kind: 'notice', title: 'Created branch x', body: [], hint: 'any key closes this' })
    expect(p.key('return')).toMatchObject({ acts: [{ type: 'close' }], taken: true })
  })

  test('a title saved with a control character still draws', () => {
    const t = mockup()
    t.rounds[0]!.title = 'List\u001b]2;PWNED\u0007 the decisions.'
    const p = pane(t)
    p.key('g')
    const text = p.text()
    expect(text).toContain('1 · List]2;PWNED the decisions.')
    expect(text).not.toContain('\u001b')
  })

  test("another session's round folds when pressed, its decisions do nothing, and f comes back", () => {
    const p = pane(mockup(), { isOwn: false })
    expect(p.press('r:3')).toEqual([])
    expect(p.text()).toContain('› 3 ▸ Plan a pane')
    expect(p.press('i:4:0')).toEqual([])
    expect(p.key('f').acts).toEqual([{ type: 'own' }])
  })

  test('pressing a row in this session asks for a jump', () => {
    const p = pane()
    expect(p.press('r:3')).toEqual([{ type: 'jump', round: 3 }])
    expect(p.press('i:3:1')).toEqual([{ type: 'jump', round: 3, item: 1 }])
    expect(p.text()).toContain('›     ✓ Mark an unanswered decision')
  })
})

const PANE = {
  plugin: 'decision-trace',
  component: 'Pane',
  requestId: 'decision-trace',
  props: { title: 'Decisions', isFocused: true, bodyColumns: 72, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const start = { cwd: '/w/crm', surface: 'terminal', isInteractive: true } as const

const command = (args = '') => ({ command: 'decision-trace', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: true, columns: 160 } })

const CHAT: SessionMessage[] = [
  { role: 'user', text: 'message 3', toolUses: [], uuid: '11111111-1111-4111-8111-111111111111' },
  { role: 'assistant', text: 'Here is the plan for the pane.', toolUses: [], uuid: '9981100d-d0ea-4519-bcc5-8702f09d46b6' },
  { role: 'assistant', text: 'Keep the tree beside the round list, or replace it?', toolUses: [], uuid: '22222222-2222-4222-8222-222222222222' },
]

type Seen = { opens: Record<string, unknown>[]; toasts: string[] }

function session(on: On, trace: Trace | null = mockup(), chat: SessionMessage[] = CHAT) {
  const seen: Seen = { opens: [], toasts: [] }
  const w = new World({ '/home/u/.claude/sessions/41.json': '{"sessionId":"s1","tmux":"work:@1.%5"}' })
  if (trace) {
    w.put(tracePath(HOME, 's1'), JSON.stringify(trace))
  }
  w.script = argv => (argv.join(' ').includes('rev-parse --verify --quiet abc123def4567890^') ? ok('head1\n') : undefined)
  wire(on, w)
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/w/crm' }))
  on('session.messages', () => ({ value: chat }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    seen.opens.push(e as Record<string, unknown>)
    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('model.complete', () => ({ value: { isAnswered: false as const, reason: 'empty-reply' as const, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }))
  return { w, seen, clock: mock.clock(on) }
}

type Drawn = { redraw: () => Promise<unknown>; findAll: (q: { type: 'Text' }) => Promise<{ text: string }[]> }

async function shown(ui: Drawn): Promise<string> {
  await ui.redraw()
  return (await ui.findAll({ type: 'Text' })).map(l => l.text).join('\n')
}

async function opened($: Engine, surface: 'terminal' | 'desktop' = 'terminal', columns = 72, args = '') {
  await $.session.start(start)
  await $.command.run(command(args))
  return $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface })
}

describe('pane', () => {
  for (const surface of ['terminal', 'desktop'] as const) {
    test(`draws a window of 3 rounds like the agreed mockup (${surface})`, async ($, on) => {
      session(on)
      const text = await shown(await opened($, surface))
      expect(text).toMatch(/^ Decisions *$/m)
      for (const line of [
        '   ▲ 2 above',
        '  3 ▾ Plan a pane that lists the rounds of a session.',
        '      ✓ Keep the tree beside the round list, or replace it',
        '        you picked: replace it, keep branching',
        '      ✓ Mark an unanswered decision ✗ at the next message',
        '      ✓ Clone decision-trace-cc to ~/Documents/work/decision-trace-cc',
        '  4 ▾ Rewrite the decision titles in ACE style.',
        '      ✗ Use the ACE-style titles and the 7 rules',
        '› 5 … Haiku is listing this round.',
        '   ▼ 0 below',
      ]) {
        expect(text).toContain(line)
      }
      expect(text).not.toContain('List the decisions in a pasted reply.')
      expect(text).not.toContain('Write a prompt that lists the decisions')
      expect(text).toContain('click for keys')
    })
  }

  test('each row is a button, and the above and below lines are dim', async ($, on) => {
    session(on)
    const ui = await opened($)
    expect((await ui.findAll({ type: 'Button' })).map(b => b.key)).toEqual(['r:3', 'i:3:0', 'i:3:1', 'i:3:2', 'r:4', 'i:4:0', 'r:5'])
    const texts = await ui.findAll({ type: 'Text' })
    expect(texts.find(t => t.text === '  ▲ 2 above')?.props.dimColor).toBe(true)
    expect(texts.find(t => t.text === '  ▼ 0 below')?.props.dimColor).toBe(true)
  })

  test('a blank line stands between two rounds', async ($, on) => {
    session(on)
    const lines = (await shown(await opened($))).split('\n')
    const clone = lines.findIndex(l => l.startsWith('      ✓ Clone decision-trace-cc'))
    const four = lines.findIndex(l => l.startsWith('  4 ▾ Rewrite'))
    expect(clone).toBeGreaterThan(-1)
    expect(lines.slice(clone + 1, four).some(l => l.trim() === '')).toBe(true)
  })

  test('the pane is transparent, so the terminal background shows through', async ($, on) => {
    const { seen } = session(on)
    const ui = await opened($)
    expect(seen.opens.length).toBeGreaterThan(0)
    expect(seen.opens.every(o => o.backgroundColor === 'transparent' && o.title === 'Decisions')).toBe(true)
    const root = (await ui.drawn()) as { props: Record<string, unknown> }
    expect(root.props).toMatchObject({ width: 72, height: 30 })
    expect(root.props.backgroundColor).toBeUndefined()
    const texts = await ui.findAll({ type: 'Text' })
    expect(texts.every(t => t.props.backgroundColor === undefined)).toBe(true)
  })

  test('the marks have their colours', async ($, on) => {
    session(on)
    const texts = await (await opened($)).findAll({ type: 'Text' })
    expect(texts.find(t => t.text === '✓')?.props.color).toBe('greenBright')
    expect(texts.find(t => t.text === '✗')?.props.color).toBe('redBright')
  })

  test('pressing a round moves the cursor there and keeps the list on screen', async ($, on) => {
    session(on)
    const ui = await opened($)
    await ui.press({ key: 'r:3' })
    const text = await shown(ui)
    expect(text).toContain('› 3 ▾ Plan a pane')
    expect(text).not.toContain('Something went wrong')
  })

  test('a jump that finds no reply says so', async ($, on) => {
    const { seen } = session(on, mockup(), [])
    const ui = await opened($)
    await ui.press({ key: 'r:3' })
    expect(seen.toasts.join(' ')).toContain("Couldn't find that reply in the chat.")
  })

  test('a failed list call shows ⚠ and why', async ($, on) => {
    const t = mockup()
    t.rounds[4] = r(5, '', [], { list: { state: 'failed', attempt: 2, at, error: 'API error 529' }, next: undefined })
    session(on, t)
    const text = await shown(await opened($))
    expect(text).toContain('› 5 ⚠ The list call failed. It tries again soon.')
    expect(text).toContain('the list call failed: API error 529')
  })

  test('a change to the rounds file shows within a tick', async ($, on) => {
    const { w, clock } = session(on)
    const ui = await opened($)
    const t = mockup()
    t.rounds[4] = r(5, 'Build the new pane.', [it('Commit the change', 'open')], { next: undefined })
    w.put(tracePath(HOME, 's1'), JSON.stringify(t))
    await clock.advance(250)
    const text = await shown(ui)
    expect(text).toContain('5 ▾ Build the new pane.')
    expect(text).toContain('›     ○ Commit the change')
  })

  test('a long title wraps under itself', async ($, on) => {
    session(on)
    const text = await shown(await opened($, 'terminal', 40))
    expect(text).toContain('  3 ▾ Plan a pane that lists the rounds')
    expect(text).toContain('      of a session.')
  })

  test('a session with no rounds says so', async ($, on) => {
    session(on, null)
    expect(await shown(await opened($))).toContain('No rounds yet in this session.')
  })

  test('/decision-trace <id> shows another session', async ($, on) => {
    const { w } = session(on)
    const other = mockup()
    other.session_id = '24859e5a-0000'
    w.put(tracePath(HOME, '24859e5a-0000'), JSON.stringify(other))
    const ui = await opened($, 'terminal', 72, '2485')
    expect(await shown(ui)).toContain('Decisions · session 24859e5a')
  })
})
