import { describe, expect, test } from 'claude-code/testing'

import type { Item, Trace } from '../types'
import { judgePrompt, listPrompt } from '../hooks/haiku'
import type { Outcome } from '../hooks/rounds'
import {
  begin,
  bind,
  branchStart,
  due,
  finish,
  locate,
  marks,
  needed,
  newTrace,
  parseJudge,
  parseList,
  RETRY_MS,
  round,
  settle,
  start,
  waiting,
  within,
} from '../hooks/rounds'

const at = '2026-12-10T10:00:00.000Z'
const NOW = Date.parse(at)

const item = (title: string, kind: Item['kind'] = 'proposal', options: string[] = []): Item => ({
  title,
  quote: `quote for ${title}`,
  kind,
  options,
  mark: 'open',
})

const listed = (title: string, items: Item[]): Outcome => ({ ok: true, kind: 'list', listed: { title, items } })

function ended(prompt = 'Plan the pane', reply = 'Keep the tree, or replace it?'): Trace {
  let t = begin(newTrace('s1'), prompt, at)
  t = bind(t, 'turn-1')
  return finish(t, 1, reply, { cut: 'row-1', at })
}

function listedRound(items: Item[]): Trace {
  const s = start(ended(), 1, 'list', at)
  return settle(s.trace, 1, 'list', s.attempt, listed('Plan a pane.', items), at)
}

describe('rounds', () => {
  test('a typed message starts a round; the next one ends it and is saved as its next message', () => {
    let t = begin(newTrace('s1'), 'first', at)
    expect(t.rounds).toHaveLength(1)
    expect(round(t, 1)).toMatchObject({ n: 1, prompt: 'first', ended: false, title: '', items: [] })
    t = begin(t, 'second', at)
    expect(round(t, 1)).toMatchObject({ ended: true, next: 'second' })
    expect(round(t, 2)).toMatchObject({ n: 2, prompt: 'second', ended: false })
  })

  test('a turn binds to the open round once, and finish ends it with the reply', () => {
    let t = begin(newTrace('s1'), 'first', at)
    t = bind(t, 'turn-1')
    t = bind(t, 'turn-2')
    expect(round(t, 1)?.turn).toBe('turn-1')
    expect(waiting(t, 'turn-2')).toBeUndefined()
    expect(waiting(t, 'turn-1')?.n).toBe(1)
    t = finish(t, 1, 'the reply', { cut: 'row-9', at })
    expect(round(t, 1)).toMatchObject({ ended: true, reply: 'the reply', checkpoint: { cut: 'row-9' } })
    expect(waiting(t, 'turn-1')).toBeUndefined()
  })

  test('R1: no mark is set before the next message', () => {
    const t = listedRound([item('Replace the tree')])
    const r = round(t, 1)!
    expect(r.items.map(i => i.mark)).toEqual(['open'])
    expect(needed(r, 'judge')).toBe(false)
    const after = begin(t, 'yes, replace it', at)
    expect(needed(round(after, 1)!, 'judge')).toBe(true)
  })

  test('R2: the judge reads only the very next message', () => {
    let t = listedRound([item('Replace the tree')])
    t = begin(t, 'yes, replace it', at)
    t = begin(t, 'no wait, keep it', at)
    expect(round(t, 1)?.next).toBe('yes, replace it')
    expect(round(t, 2)?.next).toBe('no wait, keep it')
    expect(judgePrompt(round(t, 1)!.items, round(t, 1)!.next!)).toContain('yes, replace it')
  })

  test('R3: a mark never changes once it is set', () => {
    let t = begin(listedRound([item('Replace the tree')]), 'yes', at)
    const s = start(t, 1, 'judge', at)
    t = settle(s.trace, 1, 'judge', s.attempt, { ok: true, kind: 'judge', verdicts: [{ number: 1, verdict: 'approved', picked: '' }] }, at)
    expect(round(t, 1)?.items[0]?.mark).toBe('approved')
    expect(needed(round(t, 1)!, 'judge')).toBe(false)
    const late = settle(t, 1, 'judge', s.attempt, { ok: true, kind: 'judge', verdicts: [{ number: 1, verdict: 'rejected', picked: '' }] }, at)
    expect(round(late, 1)?.items[0]?.mark).toBe('approved')
  })

  test('R3: an answer from an older attempt is dropped', () => {
    const first = start(ended(), 1, 'list', at)
    const second = start(first.trace, 1, 'list', at)
    expect(second.attempt).toBe(2)
    const stale = settle(second.trace, 1, 'list', first.attempt, listed('Old', [item('old')]), at)
    expect(round(stale, 1)?.list.state).toBe('running')
    const fresh = settle(stale, 1, 'list', second.attempt, listed('New', [item('new')]), at)
    expect(round(fresh, 1)).toMatchObject({ title: 'New', list: { state: 'done', attempt: 2 } })
  })

  test('R4: a failed call is tried again after the wait, and a round never waits forever', () => {
    const s = start(ended(), 1, 'list', at)
    const t = settle(s.trace, 1, 'list', s.attempt, { ok: false, error: 'API error 529' }, at)
    const r = round(t, 1)!
    expect(r.list).toMatchObject({ state: 'failed', error: 'API error 529' })
    expect(due(r, 'list', false, NOW + RETRY_MS - 1)).toBe(false)
    expect(due(r, 'list', false, NOW + RETRY_MS)).toBe(true)
    expect(due(r, 'list', true, NOW + RETRY_MS)).toBe(false)
  })

  test('a call left running by a closed session is started again; one this session owns is not', () => {
    const s = start(ended(), 1, 'list', at)
    const r = round(s.trace, 1)!
    expect(due(r, 'list', false, NOW)).toBe(true)
    expect(due(r, 'list', true, NOW)).toBe(false)
  })

  test('a round still being answered needs no call', () => {
    const t = begin(newTrace('s1'), 'first', at)
    expect(due(round(t, 1)!, 'list', false, NOW)).toBe(false)
  })

  test('a round with no decisions needs no judge', () => {
    const t = begin(listedRound([]), 'thanks', at)
    expect(needed(round(t, 1)!, 'judge')).toBe(false)
  })

  test('R5: a branch gets the round even if its list call had not finished', () => {
    let t = start(ended(), 1, 'list', at).trace
    t = begin(t, 'next message', at)
    const b = branchStart(t, 1, 's2')
    expect(b.session_id).toBe('s2')
    expect(b.rounds).toHaveLength(1)
    const r = round(b, 1)!
    expect(r.list.state).toBe('running')
    expect(r.next).toBeUndefined()
    expect(due(r, 'list', false, NOW)).toBe(true)
  })

  test('a branch opens the marks of its last round again and keeps the ones before', () => {
    let t = listedRound([item('Replace the tree', 'choice', ['keep', 'replace'])])
    t = begin(t, 'replace it', at)
    let s = start(t, 1, 'judge', at)
    t = settle(s.trace, 1, 'judge', s.attempt, { ok: true, kind: 'judge', verdicts: [{ number: 1, verdict: 'approved', picked: 'replace' }] }, at)
    t = finish(bind(t, 'turn-2'), 2, 'Shall I go ahead?', { cut: 'row-2', at })
    s = start(t, 2, 'list', at)
    t = settle(s.trace, 2, 'list', s.attempt, listed('Build it.', [item('Go ahead')]), at)
    const b = branchStart(t, 1, 's2')
    expect(round(b, 1)?.items[0]).toEqual({ ...item('Replace the tree', 'choice', ['keep', 'replace']), mark: 'open' })
    expect(round(b, 1)?.judge.state).toBe('idle')
    expect(round(b, 1)?.checkpoint?.cut).toBeUndefined()
    const b2 = branchStart(t, 2, 's3')
    expect(round(b2, 1)?.items[0]).toMatchObject({ mark: 'approved', picked: 'replace' })
    expect(round(b2, 1)?.next).toBe('replace it')
  })
})

describe('marks', () => {
  test('an unanswered decision is ✗, except one that goes ahead unless the user says otherwise', () => {
    const items = [item('A'), item('B', 'default'), item('C', 'choice', ['x', 'y']), item('D', 'choice', ['x', 'y'])]
    const out = marks(items, [
      { number: 3, verdict: 'approved', picked: 'y, but only on dev' },
      { number: 4, verdict: 'rejected', picked: 'z' },
    ])
    expect(out.map(i => i.mark)).toEqual(['rejected', 'approved', 'approved', 'rejected'])
    expect(out[2]?.picked).toBe('y, but only on dev')
    expect(out[3]?.picked).toBeUndefined()
    expect(out[1]?.picked).toBeUndefined()
  })
})

describe("Haiku's answers", () => {
  test('a list answer gives the title and the decisions, and drops a decision with no quote', () => {
    const answer = JSON.stringify({
      title: 'Plan a pane that lists the rounds of a session.',
      decisions: [
        { title: 'Keep the tree beside the round list, or replace it', quote: 'keep the tree, or replace it?', kind: 'choice', options: ['keep', 'replace'] },
        { title: 'Clone the repo', quote: 'Shall I clone it?', kind: 'proposal', options: ['ignored'] },
        { title: 'No quote', quote: '', kind: 'proposal', options: [] },
        { title: 'Odd kind', quote: 'Go?', kind: 'banana', options: [] },
      ],
      left_out: ['states a fact'],
    })
    const l = parseList('Here you go:\n' + answer + '\nDone.')
    expect(l.title).toBe('Plan a pane that lists the rounds of a session.')
    expect(l.items.map(i => [i.title, i.kind, i.options])).toEqual([
      ['Keep the tree beside the round list, or replace it', 'choice', ['keep', 'replace']],
      ['Clone the repo', 'proposal', []],
      ['Odd kind', 'proposal', []],
    ])
    expect(l.items.every(i => i.mark === 'open')).toBe(true)
  })

  test('a list answer keeps the context pieces, and drops empty ones and a copy of the quote', () => {
    const answer = JSON.stringify({
      title: 'Leave the scripts alone.',
      decisions: [
        {
          title: 'Leave the five scripts alone',
          quote: 'Leave them alone.',
          context: ['Nobody runs them.', '', 'Leave them alone.', 'What would change my mind: you run one again.'],
          kind: 'proposal',
          options: [],
        },
        { title: 'No context given', quote: 'Go?', kind: 'proposal', options: [] },
      ],
      left_out: [],
    })
    const l = parseList(answer)
    expect(l.items.map(i => i.context)).toEqual([['Nobody runs them.', 'What would change my mind: you run one again.'], []])
  })

  test('a judge answer gives a verdict per number', () => {
    const v = parseJudge('{"verdicts":[{"number":1,"verdict":"approved","picked":"replace"},{"number":2,"verdict":"maybe","picked":""},{"verdict":"rejected"}]}')
    expect(v).toEqual([
      { number: 1, verdict: 'approved', picked: 'replace' },
      { number: 2, verdict: 'not_answered', picked: '' },
    ])
  })

  test('an answer with no JSON is an error', () => {
    expect(() => parseList('I could not do that.')).toThrow('no JSON')
    expect(() => parseJudge('[1, 2]')).toThrow()
  })

  test('the list prompt holds the message and the reply', () => {
    const p = listPrompt('Plan the pane', 'Keep the tree, or replace it?')
    expect(p).toContain('<message>\nPlan the pane\n</message>')
    expect(p).toContain('<reply>\nKeep the tree, or replace it?\n</reply>')
    expect(p).toContain('Start with a verb')
  })

  test('the judge prompt numbers the decisions and names their kind', () => {
    const p = judgePrompt([item('A', 'choice', ['x', 'y']), item('B', 'default')], 'go with x')
    expect(p).toContain('1. A (a choice between: x | y)')
    expect(p).toContain('2. B (goes ahead unless I say otherwise)')
    expect(p).toContain('<message>\ngo with x\n</message>')
  })
})

describe('finding a quote in a reply', () => {
  test('finds it across markdown, line breaks, curly quotes and case', () => {
    const text = 'Two ways:\n\n1. **Keep** the tree beside the list,\n   or replace it — your call.\n\nI’d replace it.'
    const span = locate(text, 'keep the tree beside the list, or replace it - your call')
    expect(span).not.toBeNull()
    expect(text.slice(span!.start, span!.end)).toBe('Keep** the tree beside the list,\n   or replace it — your call')
    expect(locate(text, "I'd replace it.")).not.toBeNull()
    expect(locate(text, 'use Redis')).toBeNull()
  })

  test('a quote that ends in punctuation the reply does not have still matches', () => {
    expect(locate('Shall I clone it', 'Shall I clone it?')).toEqual({ start: 0, end: 16 })
  })

  test('within says a drawn block is part of a reply', () => {
    const reply = 'First part.\n\nSecond **part** here.'
    expect(within(reply, 'Second part here.')).toBe(true)
    expect(within(reply, 'Something else.')).toBe(false)
    expect(within(reply, '')).toBe(false)
  })
})
