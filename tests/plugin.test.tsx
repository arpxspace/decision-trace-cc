// The plugin as Claude Code runs it: a round for each typed message, the
// checkpoint each round gets at its end, and the two Haiku calls.
import type { On, SessionMessage } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { Trace } from '../types'
import { tracePath } from '../hooks/files'
import { HOME, ok, wire, World } from './fake'

const start = { cwd: '/w/crm', surface: 'terminal', isInteractive: true } as const

const REPLY = 'Two ways. Keep the tree beside the round list, or replace it? I will clone the repo to ~/w/dt unless you say no.'

const LIST = JSON.stringify({
  title: 'Plan a pane that lists the rounds of a session.',
  decisions: [
    { title: 'Keep the tree beside the round list, or replace it', quote: 'Keep the tree beside the round list, or replace it?', kind: 'choice', options: ['keep', 'replace'] },
    { title: 'Clone the repo to ~/w/dt', quote: 'I will clone the repo to ~/w/dt unless you say no.', kind: 'default', options: [] },
  ],
  left_out: [],
})

const JUDGE = JSON.stringify({ verdicts: [{ number: 1, verdict: 'approved', picked: 'replace it, keep branching' }, { number: 2, verdict: 'not_answered', picked: '' }] })

const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

type Asked = { model: string; prompt: string }

const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })

function session(on: On, answers: (string | null)[] = []) {
  const w = new World({ '/home/u/.claude/projects/-w-crm/s1.jsonl': '', '/w/crm/.git/index': 'DIRC' })
  w.script = argv => {
    const a = argv.join(' ')
    if (a.includes('--show-toplevel')) return ok('/w/crm\n')
    if (a.includes('--git-path index')) return ok('/w/crm/.git/index\n')
    if (a.includes('write-tree')) return ok('tree1\n')
    if (a.includes('commit-tree')) return ok('commit1\n')
    return undefined
  }
  wire(on, w)
  const seen = { tools: [] as string[], commands: [] as string[], asked: [] as Asked[], messages: [] as SessionMessage[] }
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/w/crm' }))
  on('session.messages', () => ({ value: seen.messages }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('tool.register', (_$, e) => {
    seen.tools.push(e.name)
    return { value: { tool: `mcp__decision-trace__${e.name}` } }
  })
  on('command.register', (_$, e) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('model.complete', (_$, e) => {
    seen.asked.push({ model: e.model, prompt: e.prompt })
    const a = answers.shift()
    return { value: a === null || a === undefined
      ? { isAnswered: false as const, reason: 'api-error' as const, status: 529, error: 'overloaded' as never, usage }
      : { isAnswered: true as const, text: a, usage } }
  })
  const trace = (): Trace => w.json(tracePath(HOME, 's1')) as Trace
  return { w, seen, trace }
}

async function oneRound($: Engine, seen: { messages: SessionMessage[] }, prompt = 'Plan the pane', reply = REPLY, turnId = 'turn-1') {
  await $.prompt.submit(typed(prompt))
  await $.turn.start({ text: prompt, turnId })
  seen.messages.push({ role: 'user', text: prompt, toolUses: [], uuid: `u-${turnId}` }, { role: 'assistant', text: reply, toolUses: [], uuid: `a-${turnId}` })
  await $.turn.complete({ answer: reply, turnId, reason: 'answer', isAborted: false, durationMs: 5 })
}

describe('session start', () => {
  test('registers the command and no tools', async ($, on) => {
    const { seen } = session(on)
    await $.session.start(start)
    expect(seen.tools).toEqual([])
    expect(seen.commands).toEqual(['decision-trace'])
  })
})

describe('rounds', () => {
  test('a typed message starts a round, and the end of the turn saves the reply and a checkpoint', async ($, on) => {
    const { w, seen, trace } = session(on)
    await $.session.start(start)
    await oneRound($, seen)
    const r = trace().rounds[0]
    expect(r).toMatchObject({ n: 1, prompt: 'Plan the pane', reply: REPLY, ended: true, turn: 'turn-1' })
    expect(r?.checkpoint).toMatchObject({
      cut: 'a-turn-1',
      repo: '/w/crm',
      commit: 'commit1',
      ref: 'refs/decision-trace/checkpoints/s1/r1',
      prompt: 'Plan the pane',
      prompt_number: 1,
    })
    expect(trace().folder).toBe('/w/crm')
    expect(w.runs[1]?.argv).toEqual(['chmod', '700', HOME.state])
  })

  test('a slash command, a prompt nobody typed, and a subagent turn make no round', async ($, on) => {
    const { w, seen } = session(on)
    await $.session.start(start)
    await $.prompt.submit({ ...typed('/effort high'), command: { name: 'effort', args: 'high' } })
    await $.prompt.submit({ ...typed('a background note'), isMeta: true })
    await $.turn.complete({ answer: 'done', turnId: 'sub-1', agentId: 'agent-1', reason: 'answer', isAborted: false, durationMs: 5 })
    expect(w.text(tracePath(HOME, 's1'))).toBeUndefined()
    expect(seen.asked).toHaveLength(0)
  })

  test('Haiku lists the decisions of an ended round, then reads the next message to mark them', async ($, on) => {
    const { seen, trace } = session(on, [LIST, JUDGE])
    const clock = mock.clock(on)
    await $.session.start(start)
    await oneRound($, seen)
    await clock.advance(250)
    expect(seen.asked).toHaveLength(1)
    expect(seen.asked[0]?.model).toBe('haiku')
    expect(seen.asked[0]?.prompt).toContain(REPLY)
    let r = trace().rounds[0]!
    expect(r.title).toBe('Plan a pane that lists the rounds of a session.')
    expect(r.items.map(i => [i.kind, i.mark])).toEqual([['choice', 'open'], ['default', 'open']])
    expect(r.list.state).toBe('done')

    await $.prompt.submit(typed('replace it, keep branching'))
    await clock.advance(250)
    expect(seen.asked).toHaveLength(2)
    expect(seen.asked[1]?.prompt).toContain('replace it, keep branching')
    r = trace().rounds[0]!
    expect(r.items.map(i => i.mark)).toEqual(['approved', 'approved'])
    expect(r.items[0]?.picked).toBe('replace it, keep branching')
    expect(r.judge.state).toBe('done')
    expect(trace().rounds[1]).toMatchObject({ n: 2, ended: false })
    await clock.advance(250)
    expect(seen.asked).toHaveLength(2)
  })

  test('a failed Haiku call is marked failed, with its reason', async ($, on) => {
    const { seen, trace } = session(on, [null])
    const clock = mock.clock(on)
    await $.session.start(start)
    await oneRound($, seen)
    await clock.advance(250)
    expect(trace().rounds[0]?.list).toMatchObject({ state: 'failed', attempt: 1, error: 'API error 529' })
  })

  test('an answer that is not JSON fails the call', async ($, on) => {
    const { seen, trace } = session(on, ['Sorry, I cannot help with that.'])
    const clock = mock.clock(on)
    await $.session.start(start)
    await oneRound($, seen)
    await clock.advance(250)
    expect(trace().rounds[0]?.list).toMatchObject({ state: 'failed', error: 'the answer held no JSON' })
  })
})

describe('the highlight in the chat', () => {
  const MESSAGE = { plugin: 'decision-trace', component: 'AssistantMessage', requestId: 'msg-1', props: { text: REPLY, isFirstOfReply: true } } as const
  const PANE = {
    plugin: 'decision-trace',
    component: 'Pane',
    requestId: 'decision-trace',
    props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 24 }, view: {} },
  } as const

  type Decision = { quote: string; context?: string[] }

  async function lit($: Engine, on: On, surface: 'terminal' | 'desktop', reply: string, decisions: Decision[], press = 'i:1:0') {
    const list = JSON.stringify({
      title: 'Plan the pane.',
      decisions: decisions.map((d, i) => ({ title: `Decision ${i + 1}`, quote: d.quote, context: d.context ?? [], kind: 'proposal', options: [] })),
      left_out: [],
    })
    const { seen } = session(on, [list])
    const clock = mock.clock(on)
    const drawn: string[] = []
    on('ui.render', { component: 'AssistantMessage' }, async (_$, e) => {
      drawn.push(e.props.text)
      const { Text } = _$.ui.resolve(e)
      return <Text>{e.props.text}</Text>
    })
    await $.session.start(start)
    await oneRound($, seen, 'Plan the pane', reply)
    await clock.advance(250)
    const message = await $.ui.mount({ ...MESSAGE, props: { text: reply, isFirstOfReply: true }, surface })
    const pane = await $.ui.mount({ ...PANE, surface })
    await clock.advance(250)
    await pane.redraw()
    await pane.press({ key: press })
    await message.redraw()
    return { drawn: () => drawn.at(-1), message, pane }
  }

  type Node = { type: string; props?: Record<string, unknown>; children?: unknown[] }
  const walk = (node: unknown, out: Node[] = []): Node[] => {
    if (typeof node !== 'object' || node === null) return out
    const n = node as Node
    return (n.children ?? []).reduce<Node[]>((acc, c) => walk(c, acc), [...out, n])
  }
  const parts = async (message: Awaited<ReturnType<typeof lit>>['message']) =>
    walk(await message.drawn())
      .filter(n => n.type === 'Markdown')
      .map(n => ({ text: n.props?.text, dim: n.props?.dimColor === true }))

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`a decision picked in the pane keeps its paragraph bright and dims the rest; a second press gives the reply back to Claude Code (${surface})`, async ($, on) => {
      const reply = ['Two ways.', 'Keep the tree beside the round list, or replace it?', 'I will clone the repo to ~/w/dt unless you say no.'].join('\n\n')
      const { drawn, message, pane } = await lit($, on, surface, reply, [
        { quote: 'Keep the tree beside the round list, or replace it?' },
        { quote: 'I will clone the repo to ~/w/dt unless you say no.' },
      ], 'i:1:1')
      expect(await parts(message)).toEqual([
        { text: 'Two ways.', dim: true },
        { text: 'Keep the tree beside the round list, or replace it?', dim: true },
        { text: 'I will clone the repo to ~/w/dt unless you say no.', dim: false },
      ])
      await pane.press({ key: 'i:1:1' })
      await message.redraw()
      expect(await parts(message)).toEqual([])
      expect(drawn()).toBe(reply)
    })

    test(`a decision keeps its context paragraphs bright too, even where they are spread out (${surface})`, async ($, on) => {
      const reply = ['Leave the five scripts alone.', 'Nobody runs them. The live pipeline is F#.', 'Click is one more package to install.', 'What would change my mind: you run one again.'].join('\n\n')
      const { message } = await lit($, on, surface, reply, [
        { quote: 'Leave the five scripts alone.', context: ['Nobody runs them.', 'What would change my mind: you run one again.'] },
      ])
      expect((await parts(message)).map(p => p.dim)).toEqual([false, false, true, false])
    })

    test(`a picture in a fence stays one part, with its blank lines inside (${surface})`, async ($, on) => {
      const reply = ['Choose.', '```\n keep  ◀\n\n replace\n```', 'Which one?'].join('\n\n')
      const { message } = await lit($, on, surface, reply, [{ quote: 'Choose.', context: ['keep  ◀'] }])
      expect(await parts(message)).toEqual([
        { text: 'Choose.', dim: false },
        { text: '```\n keep  ◀\n\n replace\n```', dim: false },
        { text: 'Which one?', dim: true },
      ])
    })

    test(`the dim drawing keeps the bullet on the first part of a reply (${surface})`, async ($, on) => {
      const { message } = await lit($, on, surface, 'Two ways.\n\nPick one.', [{ quote: 'Pick one.' }])
      const texts = walk(await message.drawn()).filter(n => n.type === 'Text')
      expect(texts.some(t => (t.children ?? []).join('') === '● ')).toBe(true)
    })
  }
})
