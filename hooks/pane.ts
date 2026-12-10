import type { Item, PaneState, Round, Stub, Trace, ViewProps } from '../types'
import { charWidth, printable, short, when, width, wrap } from './text'

const DETAIL_LINES = 4

export const WINDOW = 3

export type Style = { color?: string; bold?: boolean; dim?: boolean; underline?: boolean }

const PLAIN: Style = {}
const DIM: Style = { dim: true }
const TITLE: Style = { color: 'cyanBright', bold: true }
const BRANCH: Style = { color: 'cyanBright' }
const BOLD: Style = { bold: true }
const ERR: Style = { color: 'redBright' }
const WARN: Style = { color: 'yellowBright' }
const MARK: Record<Item['mark'], { text: string; style: Style }> = {
  approved: { text: '✓', style: { color: 'greenBright' } },
  rejected: { text: '✗', style: { color: 'redBright' } },
  open: { text: '○', style: { color: 'yellowBright' } },
}

export type Seg = { text: string; style: Style }
export type Line = Seg[]

export type Row =
  | { kind: 'round'; n: number }
  | { kind: 'item'; n: number; i: number }
  | { kind: 'branch'; n: number; session: string }

type ScreenLine = { row: number; first: boolean; line: Line }

export type View = {
  props: ViewProps
  local: PaneState
  trace: Trace | null
  rows: Row[]
  screen: ScreenLine[]
  info: Line[]
  gh: number
  w: number
  h: number
  above: number
  below: number
}

export type Block = { line: Line } | { press: string; lines: Line[] }

export type Act =
  | { type: 'jump'; round: number; item?: number }
  | { type: 'branch'; session: string; round: number; focus: boolean }
  | { type: 'create' }
  | { type: 'close' }
  | { type: 'open'; session: string; round?: number }
  | { type: 'own' }
  | { type: 'quit' }
  | { type: 'notice'; title: string; body: string[] }

export function fresh(session: string, before?: PaneState | null): PaneState {
  return { session, folds: {}, cur: '', idx: 0, atEnd: true, top: 0, offset: 0, goToN: before?.goToN ?? 0, used: before?.used ?? false }
}

export function rowKey(r: Row | undefined): string {
  if (!r) {
    return ''
  }
  return r.kind === 'round' ? `r:${r.n}` : r.kind === 'item' ? `i:${r.n}:${r.i}` : `b:${r.session}`
}

function find(rows: Row[], key: string): number {
  return key === '' ? -1 : rows.findIndex(r => rowKey(r) === key)
}

const roundOf = (t: Trace | null, n: number) => t?.rounds.find(r => r.n === n)

function openByDefault(t: Trace, r: Round): boolean {
  if (r.items.length === 0) {
    return false
  }
  const recent = t.rounds.filter(x => x.items.length > 0).slice(-2)
  return recent.includes(r) || r.items.some(it => it.mark === 'open')
}

function isOpen(t: Trace, r: Round, folds: Record<string, boolean>): boolean {
  return r.items.length > 0 && (folds[String(r.n)] ?? openByDefault(t, r))
}

function layout(t: Trace | null, branches: Record<string, Stub[]>, folds: Record<string, boolean>): Row[] {
  const rows: Row[] = []
  for (const r of t?.rounds ?? []) {
    rows.push({ kind: 'round', n: r.n })
    if (t && isOpen(t, r, folds)) {
      r.items.forEach((_, i) => rows.push({ kind: 'item', n: r.n, i }))
    }
    for (const b of branches[String(r.n)] ?? []) {
      rows.push({ kind: 'branch', n: r.n, session: b.session })
    }
  }
  return rows
}

function step(rows: Row[], idx: number, d: number): number {
  if (rows.length === 0) {
    return 0
  }
  return Math.max(0, Math.min(idx + d, rows.length - 1))
}

function graphHeight(h: number, info: number): number {
  return h < 12 ? Math.max(h - 6 - info, 1) : Math.max(h - 8 - info, 1)
}

const overlayHeight = (h: number) => (h < 12 ? h - 1 : h - 3)

const viewWidth = (w: number) => Math.max(w - 3, 10)

const numWidth = (t: Trace | null) => String(t?.rounds.at(-1)?.n ?? 1).length

function roundHead(r: Round): { sym: Seg; text: string; style: Style } {
  if (!r.ended) {
    return { sym: { text: '…', style: DIM }, text: r.title || 'Waiting for the reply.', style: DIM }
  }
  if (r.list.state === 'failed') {
    return { sym: { text: '⚠', style: WARN }, text: r.title || 'The list call failed. It tries again soon.', style: PLAIN }
  }
  if (r.list.state !== 'done') {
    return { sym: { text: '…', style: DIM }, text: 'Haiku is listing this round.', style: DIM }
  }
  if (r.items.length === 0) {
    return { sym: { text: '·', style: DIM }, text: r.title || `Round ${r.n}`, style: DIM }
  }
  return { sym: { text: '▸', style: PLAIN }, text: r.title || `Round ${r.n}`, style: PLAIN }
}

const lineWidth = (line: Line) => line.reduce((n, p) => n + width(p.text), 0)

function wrapped(head: Line, text: string, style: Style, w: number, tail: Line[] = []): Line[] {
  const indent = lineWidth(head)
  const room = Math.max(viewWidth(w) - indent, 8)
  const parts = wrap(text, room, Number.POSITIVE_INFINITY)
  if (parts.length === 0) {
    parts.push('')
  }
  const pad: Line = [{ text: ' '.repeat(indent), style: PLAIN }]
  return [...parts.map((part, k) => [...(k === 0 ? head : pad), { text: part, style }]), ...tail]
}

function rowLines(v: { trace: Trace | null; props: ViewProps; local: PaneState }, row: Row, selected: boolean, w: number): Line[] {
  const t = v.trace
  const nw = numWidth(t)
  const r = roundOf(t, row.n)
  if (!t || !r) {
    return [[]]
  }
  const sel = (s: Style): Style => (selected ? { ...s, bold: true, underline: true } : s)
  if (row.kind === 'round') {
    const head = roundHead(r)
    const sym = head.sym.text === '▸' && isOpen(t, r, v.local.folds) ? { ...head.sym, text: '▾' } : head.sym
    const prefix: Line = [
      { text: String(r.n).padStart(nw), style: head.style === DIM ? DIM : PLAIN },
      { text: ' ', style: PLAIN },
      sym,
      { text: ' ', style: PLAIN },
    ]
    return wrapped(prefix, head.text, sel(head.style), w)
  }
  const indent: Seg = { text: ' '.repeat(nw + 3), style: PLAIN }
  if (row.kind === 'branch') {
    const b = (v.props.data?.branches[String(row.n)] ?? []).find(x => x.session === row.session)
    const text = b ? `${b.name} · ${b.rounds === 1 ? '1 round' : `${b.rounds} rounds`}` : row.session
    return wrapped([indent, { text: '⎇', style: BRANCH }, { text: ' ', style: PLAIN }], text, sel(BRANCH), w)
  }
  const it = r.items[row.i]
  if (!it) {
    return [[]]
  }
  const mark = MARK[it.mark]
  const head: Line = [indent, { text: mark.text, style: mark.style }, { text: ' ', style: PLAIN }]
  const picked = it.picked
    ? wrapped([{ text: ' '.repeat(nw + 5), style: PLAIN }], `you picked: ${it.picked}`, DIM, w)
    : []
  return wrapped(head, it.title, sel(PLAIN), w, picked)
}

function windowTop(t: Trace | null, rows: Row[], idx: number, before: number): number {
  const rounds = t?.rounds ?? []
  const most = Math.max(rounds.length - WINDOW, 0)
  const at = rounds.findIndex(r => r.n === rows[idx]?.n)
  const top = Math.max(0, Math.min(before, most))
  if (at < 0) {
    return top
  }
  if (at < top) {
    return at
  }
  if (at >= top + WINDOW) {
    return Math.min(at - WINDOW + 1, most)
  }
  return top
}

export function resolve(props: ViewProps, before: PaneState | null | undefined, w: number, h: number): View {
  const session = props.data?.session ?? ''
  const l = before && before.session === session ? { ...before, top: before.top ?? 0 } : fresh(session, before)
  const trace = props.data?.trace ?? null
  const goTo = props.goTo && props.goTo.n !== l.goToN ? props.goTo : null
  if (goTo && trace) {
    l.folds = { ...l.folds, [String(goTo.round)]: true }
  }
  const rows = layout(trace, props.data?.branches ?? {}, l.folds)

  let idx: number
  if (goTo && find(rows, `r:${goTo.round}`) >= 0) {
    idx = find(rows, `r:${goTo.round}`)
    l.atEnd = false
  } else if (l.atEnd && rows.length > 0) {
    idx = rows.length - 1
  } else if (find(rows, l.cur) >= 0) {
    idx = find(rows, l.cur)
  } else {
    idx = Math.max(0, Math.min(l.idx, rows.length - 1))
  }
  if (goTo && rows.length > 0) {
    l.goToN = goTo.n
  }
  l.cur = rowKey(rows[idx])
  l.idx = idx
  l.top = windowTop(trace, rows, idx, l.top)

  const rounds = trace?.rounds ?? []
  const shownRounds = new Set(rounds.slice(l.top, l.top + WINDOW).map(r => r.n))
  const screen: ScreenLine[] = []
  rows.forEach((row, i) => {
    if (!shownRounds.has(row.n)) {
      return
    }
    if (row.kind === 'round' && screen.length > 0) {
      screen.push({ row: -1, first: false, line: [] })
    }
    rowLines({ trace, props, local: l }, row, i === idx, w).forEach((line, k) => screen.push({ row: i, first: k === 0, line }))
  })

  const all = details(props, trace, rows[idx], w)
  const most = Math.max(DETAIL_LINES, Math.floor(h / 2) - 2)
  const info = all.length > most ? [...all.slice(0, most - 1), say('  …', DIM)] : all
  while (info.length < DETAIL_LINES) {
    info.push([])
  }
  const gh = graphHeight(h, info.length)

  const margin = Math.min(2, Math.floor((gh - 1) / 2))
  const first = screen.findIndex(line => line.row === idx)
  let last = first
  while (screen[last + 1]?.row === idx) {
    last++
  }
  let offset = Math.min(l.offset, Math.max(screen.length - gh, 0))
  if (last + margin >= offset + gh) {
    offset = last + margin - gh + 1
  }
  if (first - margin < offset) {
    offset = first - margin
  }
  l.offset = Math.max(0, Math.min(offset, screen.length - gh))
  const above = l.top
  const below = Math.max(rounds.length - l.top - WINDOW, 0)
  return { props, local: l, trace, rows, screen, info, gh, w, h, above, below }
}

function cut(line: Line, from: number, n: number): Line {
  const out: Line = []
  let col = 0
  for (const p of line) {
    let part = ''
    for (const ch of p.text) {
      const cw = charWidth(ch)
      if (col >= from && col + cw <= from + n) {
        part += ch
      } else if (col < from + n && col + cw > from) {
        part += ' '
      }
      col += cw
    }
    if (part !== '') {
      out.push({ text: part, style: p.style })
    }
  }
  return out
}

const say = (text: string, style: Style = PLAIN): Line => [{ text: printable(text.replace(/\s*\n\s*/g, ' ')), style }]

function header(v: View): Line {
  const line: Line = [
    { text: ' ', style: PLAIN },
    { text: 'Decisions', style: TITLE },
  ]
  if (!v.props.isOwn && v.props.data) {
    line.push({ text: ` · session ${short(v.props.data.session)}`, style: DIM })
  }
  if (v.props.error !== '') {
    line.push(...say(' · ' + v.props.error, ERR))
  }
  return line
}

function centered(w: number, ...lines: string[]): Line[] {
  return [[], ...lines.map(l => [{ text: ' '.repeat(Math.max(Math.floor((w - width(l)) / 2), 0)) + l, style: DIM }])]
}

function listLine(v: View, k: number): Line {
  const s = v.screen[k] as ScreenLine
  const isCursor = s.first && s.row === v.local.idx
  const mark: Line = isCursor ? [{ text: '›', style: TITLE }, { text: ' ', style: PLAIN }] : say('  ')
  return [...mark, ...s.line]
}

const hasRounds = (v: View) => !!v.props.data && !!v.trace && v.trace.rounds.length > 0

function listBlocks(v: View): Block[] {
  const gh = v.gh
  if (!v.props.data) {
    return fill(centered(v.w, 'Loading…'), gh).map(line => ({ line }))
  }
  if (!hasRounds(v)) {
    const words = v.props.isOwn
      ? centered(v.w, 'No rounds yet in this session.', "They show up here after Claude's first reply.")
      : centered(v.w, 'That session has no rounds.')
    return fill(words, gh).map(line => ({ line }))
  }
  const out: Block[] = []
  const end = Math.min(v.screen.length, v.local.offset + gh)
  for (let k = v.local.offset; k < end; k++) {
    const s = v.screen[k] as ScreenLine
    if (s.row < 0) {
      out.push({ line: [] })
      continue
    }
    const press = rowKey(v.rows[s.row])
    const last = out.at(-1)
    if (last && 'press' in last && last.press === press) {
      last.lines.push(listLine(v, k))
    } else {
      out.push({ press, lines: [listLine(v, k)] })
    }
  }
  return out
}

function fill(lines: Line[], n: number): Line[] {
  const out = [...lines]
  while (out.length < n) {
    out.push([])
  }
  return out.slice(0, n)
}

function markWords(it: Item): string {
  switch (it.mark) {
    case 'approved':
      return it.kind === 'choice' ? '✓ you answered' : '✓ approved'
    case 'rejected':
      return '✗ turned down, or not answered'
    default:
      return '○ waiting for your reply'
  }
}

function kindWords(it: Item): string {
  switch (it.kind) {
    case 'choice':
      return `a choice: ${it.options.join(' · ')}`
    case 'default':
      return 'goes ahead unless you say otherwise'
    default:
      return 'a proposal'
  }
}

function callWords(r: Round): string {
  if (!r.ended) {
    return 'Claude is still replying'
  }
  if (r.list.state === 'failed') {
    return `the list call failed: ${r.list.error ?? 'no reason given'}`
  }
  if (r.list.state !== 'done') {
    return 'Haiku is listing this round'
  }
  if (r.judge.state === 'failed') {
    return `the judge call failed: ${r.judge.error ?? 'no reason given'}`
  }
  if (r.judge.state === 'running' || (r.next !== undefined && r.items.length > 0 && r.judge.state !== 'done')) {
    return 'Haiku is reading your reply'
  }
  return r.items.length === 1 ? '1 decision' : `${r.items.length} decisions`
}

function details(props: ViewProps, t: Trace | null, row: Row | undefined, columns: number): Line[] {
  const r = row ? roundOf(t, row.n) : undefined
  if (!t || !row || !r) {
    return []
  }
  const w = Math.max(columns - 4, 10)
  const text = (s: string, style: Style): Line[] => wrap(s, w, Number.POSITIVE_INFINITY).map(l => [{ text: '  ' + l, style }])
  if (row.kind === 'branch') {
    const b = (props.data?.branches[String(row.n)] ?? []).find(x => x.session === row.session)
    return [
      ...text(`⎇ ${b?.name ?? row.session}`, BOLD),
      ...text(`A branch made from the end of round ${row.n}, in session ${short(row.session)}`, DIM),
      ...text('Enter opens its rounds. There, p comes back here.', PLAIN),
    ]
  }
  if (row.kind === 'item') {
    const it = r.items[row.i]
    if (!it) {
      return []
    }
    return [
      ...text(it.title, BOLD),
      ...text(`${markWords(it)} · ${kindWords(it)}`, DIM),
      ...(it.picked ? text(`you picked: ${it.picked}`, PLAIN) : []),
      ...text(`"${it.quote}"`, PLAIN),
    ]
  }
  const meta = `Round ${r.n} · ${when(r.at)} · ${callWords(r)}`
  return [...text(r.title || `Round ${r.n}`, BOLD), ...text(meta, DIM), ...text(`Your message: ${r.prompt}`, PLAIN)]
}

function help(v: View): string {
  const items: string[] = []
  if (!v.local.used) {
    items.push('click for keys')
  }
  items.push('j/k move')
  if (v.trace?.branch) {
    items.push('p parent')
  }
  if (!v.props.isOwn) {
    items.push('f this session')
  }
  items.push(v.props.isOwn ? 'enter jump' : 'enter open', 'space fold', 'b branch', '. latest', 'q close', 'esc prompt')
  let h = ''
  for (const it of items) {
    const next = h === '' ? it : `${h} · ${it}`
    if (width(next) > v.w - 2) {
      break
    }
    h = next
  }
  return h
}

function overlayLines(v: View, height: number): Line[] {
  const o = v.props.overlay
  if (!o) {
    return []
  }
  const w = Math.max(v.w - 4, 10)
  const out: Line[] = [...wrap(o.title, w, Number.POSITIVE_INFINITY).map(l => [{ text: '  ' + l, style: BOLD }]), []]
  for (const line of o.body) {
    if (line.trim() === '') {
      out.push([])
    } else if (width(line) <= w) {
      out.push(say('  ' + line))
    } else {
      const indent = line.length - line.trimStart().length
      for (const l of wrap(line.trim(), Math.max(w - indent, 10), 50)) {
        out.push(say('  ' + ' '.repeat(indent) + l))
      }
    }
  }
  if (out.length > height) {
    out.length = height
    out[height - 1] = say('  …', DIM)
  }
  while (out.length < height) {
    out.push([])
  }
  return out
}

function fit(l: Line, w: number): Line {
  const line = cut(l, 0, w)
  const room = w - lineWidth(line)
  return room > 0 ? [...line, { text: ' '.repeat(room), style: PLAIN }] : line
}

export function blocks(v: View): Block[] {
  const tall = v.h >= 12
  const top: Line[] = tall ? [header(v), []] : [header(v)]
  const plain = (lines: Line[]): Block[] => lines.map(line => ({ line: [{ text: ' ', style: PLAIN }, ...line] }))
  let body: Block[]
  if (v.props.overlay) {
    body = [...overlayLines(v, overlayHeight(v.h)), ...(tall ? [say(v.props.overlay.hint, DIM)] : [])].map(line => ({ line }))
  } else {
    const rounds = hasRounds(v)
    const list = listBlocks(v).map(b => ('press' in b ? b : { line: b.line.length === 0 ? [] : [{ text: ' ', style: PLAIN }, ...b.line] }))
    const used = list.reduce((n, b) => n + ('press' in b ? b.lines.length : 1), 0)
    const room = Array.from({ length: Math.max(v.gh - used, 0) }, () => ({ line: [] }))
    body = [
      ...(rounds ? plain([say(`  ▲ ${v.above} above`, DIM)]) : [{ line: [] }]),
      { line: [] },
      ...list,
      { line: [] },
      ...(rounds ? plain([say(`  ▼ ${v.below} below`, DIM)]) : [{ line: [] }]),
      ...room,
      { line: say(' ' + '─'.repeat(Math.max(v.w - 2, 1)), DIM) },
      ...v.info.map(line => ({ line })),
      ...(tall ? [{ line: say(' ' + help(v), DIM) }] : []),
    ]
  }
  return [...top.map(line => ({ line })), ...body].map(b =>
    'press' in b ? { press: b.press, lines: b.lines.map(l => fit(l, v.w - 1)) } : { line: fit(b.line, v.w) },
  )
}

function toggle(v: View, l: PaneState, n: number): PaneState {
  const r = roundOf(v.trace, n)
  if (!v.trace || !r || r.items.length === 0) {
    return l
  }
  const folds = { ...l.folds, [String(n)]: !isOpen(v.trace, r, l.folds) }
  const rows = layout(v.trace, v.props.data?.branches ?? {}, folds)
  const idx = Math.max(find(rows, `r:${n}`), 0)
  return { ...l, folds, idx, cur: rowKey(rows[idx]), atEnd: false }
}

export function pressed(v: View, key: string): { local: PaneState; acts: Act[] } {
  const i = find(v.rows, key)
  const r = v.rows[i]
  if (!r) {
    return { local: v.local, acts: [] }
  }
  const l: PaneState = { ...v.local, used: true, idx: i, cur: key, atEnd: i === v.rows.length - 1 }
  if (r.kind === 'branch') {
    return { local: l, acts: [{ type: 'open', session: r.session }] }
  }
  if (!v.props.isOwn) {
    return { local: r.kind === 'round' ? toggle(v, l, r.n) : l, acts: [] }
  }
  return { local: l, acts: [r.kind === 'round' ? { type: 'jump', round: r.n } : { type: 'jump', round: r.n, item: r.i }] }
}

export function focused(v: View, key: string): PaneState {
  const i = find(v.rows, key)
  return i < 0 ? v.local : { ...v.local, used: true, idx: i, cur: key, atEnd: i === v.rows.length - 1 }
}

export function onKey(v: View, key: string): { local: PaneState; acts: Act[]; taken: boolean } {
  let l: PaneState = { ...v.local, used: true }
  const o = v.props.overlay
  if (o) {
    switch (o.kind) {
      case 'confirm':
        if (key === 'y' || key === 'Y') {
          return { local: l, acts: [{ type: 'create' }], taken: true }
        }
        if (key === 'n' || key === 'N' || key === 'q' || key === 'escape') {
          return { local: l, acts: [{ type: 'close' }], taken: true }
        }
        return { local: l, acts: [], taken: true }
      case 'working':
        return { local: l, acts: [], taken: true }
      default:
        return { local: l, acts: [{ type: 'close' }], taken: true }
    }
  }
  const r = v.rows[l.idx]
  const acts: Act[] = []
  switch (key) {
    case 'j':
    case 'down':
      l.idx = step(v.rows, l.idx, 1)
      break
    case 'k':
    case 'up':
      l.idx = step(v.rows, l.idx, -1)
      break
    case 'g':
    case 'home':
      l.idx = 0
      break
    case 'G':
    case 'end':
    case '.':
      l.idx = Math.max(v.rows.length - 1, 0)
      break
    case 'space':
    case ' ':
      return { local: r ? { ...toggle(v, l, r.n), used: true } : l, acts, taken: true }
    case 'b':
    case 'B':
      acts.push({ type: 'branch', session: v.props.data?.session ?? '', round: r?.n ?? 0, focus: key === 'B' })
      break
    case 'p':
      if (v.trace?.branch) {
        acts.push({ type: 'open', session: v.trace.branch.from_session, round: v.trace.branch.from_round })
      } else {
        acts.push({ type: 'notice', title: 'Not a branch', body: ['This session did not branch from another one, so it has no parent.'] })
      }
      break
    case 'f':
      if (!v.props.isOwn) {
        acts.push({ type: 'own' })
      }
      break
    case 'q':
      acts.push({ type: 'quit' })
      break
    default:
      return { local: v.local.used ? v.local : l, acts, taken: false }
  }
  l.cur = rowKey(v.rows[l.idx])
  l.atEnd = l.idx === v.rows.length - 1
  return { local: l, acts, taken: true }
}
