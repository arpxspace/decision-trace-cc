import type { Call, CallKind, Checkpoint, Item, Kind, Mark, Round, Trace } from '../types'
import { printable } from './text'

export const VERSION = 1

export const RETRY_MS = 30_000

export const KINDS: readonly CallKind[] = ['list', 'judge']

const idle = (): Call => ({ state: 'idle', attempt: 0 })

export function newTrace(session: string): Trace {
  return { version: VERSION, session_id: session, rounds: [] }
}

export function round(t: Trace, n: number): Round | undefined {
  return t.rounds.find(r => r.n === n)
}

function change(t: Trace, n: number, fn: (r: Round) => Round): Trace {
  return { ...t, rounds: t.rounds.map(r => (r.n === n ? fn(r) : r)) }
}

export function begin(t: Trace, prompt: string, at: string): Trace {
  const before = t.rounds.at(-1)
  const rounds = t.rounds.map(r =>
    r === before ? { ...r, ended: true, ...(r.next === undefined ? { next: prompt } : {}) } : r,
  )
  const n = (before?.n ?? 0) + 1
  return { ...t, rounds: [...rounds, { n, prompt, reply: '', ended: false, at, title: '', items: [], list: idle(), judge: idle() }] }
}

export function bind(t: Trace, turn: string): Trace {
  const r = t.rounds.at(-1)
  return r && !r.ended && r.turn === undefined ? change(t, r.n, x => ({ ...x, turn })) : t
}

export function waiting(t: Trace, turn: string): Round | undefined {
  return t.rounds.find(r => r.turn === turn && !r.ended)
}

export function finish(t: Trace, n: number, reply: string, checkpoint: Checkpoint | undefined): Trace {
  return change(t, n, r => ({ ...r, reply, ended: true, ...(checkpoint ? { checkpoint } : {}) }))
}

export function needed(r: Round, kind: CallKind): boolean {
  if (!r.ended) {
    return false
  }
  if (kind === 'list') {
    return r.list.state !== 'done'
  }
  return r.list.state === 'done' && r.items.length > 0 && r.next !== undefined && r.judge.state !== 'done'
}

export function due(r: Round, kind: CallKind, isOwned: boolean, now: number): boolean {
  if (isOwned || !needed(r, kind)) {
    return false
  }
  const c = r[kind]
  if (c.state === 'failed') {
    const at = Date.parse(c.at ?? '')
    return Number.isNaN(at) || now - at >= RETRY_MS
  }
  return true
}

export function start(t: Trace, n: number, kind: CallKind, at: string): { trace: Trace; attempt: number } {
  const attempt = (round(t, n)?.[kind].attempt ?? 0) + 1
  return { trace: change(t, n, r => ({ ...r, [kind]: { state: 'running', attempt, at } })), attempt }
}

export type Listed = { title: string; items: Item[] }

export type Verdict = { number: number; verdict: 'approved' | 'rejected' | 'not_answered'; picked: string }

export type Outcome =
  | { ok: false; error: string }
  | { ok: true; kind: 'list'; listed: Listed }
  | { ok: true; kind: 'judge'; verdicts: Verdict[] }

export function settle(t: Trace, n: number, kind: CallKind, attempt: number, outcome: Outcome, at: string): Trace {
  const r = round(t, n)
  if (!r || r[kind].attempt !== attempt || r[kind].state !== 'running') {
    return t
  }
  if (!outcome.ok) {
    return change(t, n, x => ({ ...x, [kind]: { state: 'failed', attempt, at, error: outcome.error } }))
  }
  const done: Call = { state: 'done', attempt, at }
  if (outcome.kind === 'list') {
    return change(t, n, x => ({ ...x, title: outcome.listed.title, items: outcome.listed.items, list: done }))
  }
  return change(t, n, x => ({ ...x, items: marks(x.items, outcome.verdicts), judge: done }))
}

export function marks(items: Item[], verdicts: Verdict[]): Item[] {
  return items.map((it, i) => {
    const v = verdicts.find(x => x.number === i + 1)
    const verdict = v?.verdict ?? 'not_answered'
    const mark: Mark =
      verdict === 'approved' ? 'approved' : verdict === 'rejected' ? 'rejected' : it.kind === 'default' ? 'approved' : 'rejected'
    const picked = it.kind === 'choice' && verdict === 'approved' ? clean(v?.picked ?? '') : ''
    return { ...it, mark, ...(picked ? { picked } : {}) }
  })
}

export function branchStart(t: Trace, n: number, session: string): Trace {
  const rounds = t.rounds
    .filter(r => r.n <= n)
    .map(r => {
      const { checkpoint, next, turn, ...rest } = r
      if (r.n < n) {
        return { ...rest, ...(next !== undefined ? { next } : {}), ...(checkpoint ? { checkpoint: { ...checkpoint, cut: undefined } } : {}) }
      }
      const items = r.items.map(({ picked, ...it }) => ({ ...it, mark: 'open' as Mark }))
      return { ...rest, items, judge: idle(), ...(checkpoint ? { checkpoint: { ...checkpoint, cut: undefined } } : {}) }
    })
  return { version: VERSION, session_id: session, rounds, ...(t.folder ? { folder: t.folder } : {}) }
}

export function clean(s: string): string {
  return printable(s).replace(/\s+/g, ' ').trim()
}

function json(text: string): Record<string, unknown> {
  const from = text.indexOf('{')
  const to = text.lastIndexOf('}')
  if (from < 0 || to < from) {
    throw new Error('the answer held no JSON')
  }
  const value = JSON.parse(text.slice(from, to + 1)) as unknown
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('the answer was not a JSON object')
  }
  return value as Record<string, unknown>
}

const KIND_NAMES: readonly Kind[] = ['choice', 'proposal', 'default']

const CONTEXT_PIECES = 40

const text = (v: unknown, most: number) => (typeof v === 'string' ? clean(v).slice(0, most) : '')

export function parseList(answer: string): Listed {
  const o = json(answer)
  const decisions = Array.isArray(o.decisions) ? o.decisions : []
  const items: Item[] = []
  for (const d of decisions) {
    const x = (typeof d === 'object' && d !== null ? d : {}) as Record<string, unknown>
    const title = text(x.title, 300)
    const quote = typeof x.quote === 'string' ? printable(x.quote).trim().slice(0, 2000) : ''
    if (title === '' || quote === '') {
      continue
    }
    const kind = KIND_NAMES.includes(x.kind as Kind) ? (x.kind as Kind) : 'proposal'
    const options = kind === 'choice' && Array.isArray(x.options) ? x.options.map(v => text(v, 200)).filter(Boolean) : []
    const context = Array.isArray(x.context)
      ? x.context
          .map(v => (typeof v === 'string' ? printable(v).trim().slice(0, 2000) : ''))
          .filter(v => v !== '' && v !== quote)
          .slice(0, CONTEXT_PIECES)
      : []
    items.push({ title, quote, context, kind, options, mark: 'open' })
  }
  return { title: text(o.title, 300), items }
}

export function parseJudge(answer: string): Verdict[] {
  const o = json(answer)
  const list = Array.isArray(o.verdicts) ? o.verdicts : []
  const out: Verdict[] = []
  for (const v of list) {
    const x = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
    const verdict = x.verdict === 'approved' || x.verdict === 'rejected' ? x.verdict : 'not_answered'
    if (typeof x.number === 'number') {
      out.push({ number: x.number, verdict, picked: text(x.picked, 300) })
    }
  }
  return out
}

const SKIP = new Set(['*', '`', '_', '~', '#', '>'])

const SAME: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-' }

function flatten(s: string): { flat: string; at: number[] } {
  let flat = ''
  const at: number[] = []
  let gap = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string
    if (SKIP.has(ch)) {
      continue
    }
    if (/\s/.test(ch)) {
      gap = flat !== ''
      continue
    }
    if (gap) {
      flat += ' '
      at.push(i)
      gap = false
    }
    flat += (SAME[ch] ?? ch).toLowerCase()
    at.push(i)
  }
  return { flat, at }
}

export function locate(text: string, quote: string): { start: number; end: number } | null {
  const hay = flatten(text)
  for (const q of [quote, quote.replace(/[.…:;,!?]+\s*$/, '')]) {
    const needle = flatten(q).flat
    if (needle === '') {
      continue
    }
    const i = hay.flat.indexOf(needle)
    if (i >= 0) {
      return { start: hay.at[i] as number, end: (hay.at[i + needle.length - 1] as number) + 1 }
    }
  }
  return null
}

export function within(reply: string, block: string): boolean {
  const b = flatten(block).flat.slice(0, 80)
  return b !== '' && flatten(reply).flat.includes(b)
}
