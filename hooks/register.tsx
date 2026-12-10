import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CallKind, Data, Overlay, PaneState, Round, Trace, ViewProps } from '../types'
import { create, prepare, summary as planSummary } from './branch'
import { chatPath, memoryOf, replyOf, replyRowId } from './chat'
import { take } from './checkpoint'
import type { IO, Places } from './files'
import { branchesOf, find, keepPrivate, load as loadTrace, places, short, tracePath, update as updateTrace } from './files'
import { JUDGE_SCHEMA, judgePrompt, LIST_SCHEMA, listPrompt, MODEL, TIMEOUT_MS } from './haiku'
import type { Act, Line, View } from './pane'
import { blocks, focused, onKey, pressed, resolve } from './pane'
import type { Outcome } from './rounds'
import { begin, bind, due, finish, KINDS, locate, parseJudge, parseList, round, settle, start, waiting, within } from './rounds'
import { printable } from './text'

const PANE = 'decision-trace'
const CHECK_EVERY = 250
const RELOAD_EVERY = 2000
const PUMP_EVERY = 5000

type BranchAsk = { session: string; round: number; focus: boolean }

const NOT_FOUND = "Couldn't find that reply in the chat."

const shownAtom = atom({ plugin: 'decision-trace', key: 'shown' } as const, null)
const dataAtom = atom({ plugin: 'decision-trace', key: 'data' } as const, null, { shape: 'rounds-1' })
const errorAtom = atom({ plugin: 'decision-trace', key: 'error' } as const, '')
const overlayAtom = atom({ plugin: 'decision-trace', key: 'overlay' } as const, null)
const highlightAtom = atom({ plugin: 'decision-trace', key: 'highlight' } as const, null)
const paneAtom = atom({ plugin: 'decision-trace', key: 'pane' } as const, null)

const mod = {
  places: null as Places | null,
  session: '',
  isOpen: false,
  toCreate: null as BranchAsk | null,
  loaded: { session: '', path: '', mtime: -1, text: '', at: 0 },
  isLoading: false,
  owned: new Map<string, number>(),
  isPumping: false,
  kick: false,
  pumped: { stamp: -1, at: 0 },
  size: { columns: 72, rows: 30 },
}

const notice = (title: string, body: string[]): Overlay => ({ kind: 'notice', title, body, hint: 'any key closes this' })

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

const firstLine = (text: string) => text.split('\n')[0] ?? ''

function io($: EngineInterface): IO {
  return {
    read: path => $.fs.read(path),
    write: (path, text) => $.fs.write(path, text),
    list: async path => (await $.fs.list(path)).map(e => ({ name: e.name, kind: e.kind, mtimeMs: e.mtimeMs })),
    stat: async path => {
      try {
        const s = await $.fs.stat(path)
        return { kind: s.kind, mtimeMs: s.mtimeMs }
      } catch {
        return null
      }
    },
    run: async (argv, init) => {
      const ran = await $.process.run(argv, init)
      return { exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr }
    },
  }
}

async function where($: EngineInterface): Promise<Places> {
  mod.places ??= places({
    OS: await $.env.get('OS'),
    HOME: await $.env.get('HOME'),
    USERPROFILE: await $.env.get('USERPROFILE'),
    XDG_STATE_HOME: await $.env.get('XDG_STATE_HOME'),
    LOCALAPPDATA: await $.env.get('LOCALAPPDATA'),
    CLAUDE_CONFIG_DIR: await $.env.get('CLAUDE_CONFIG_DIR'),
    TERM_PROGRAM: await $.env.get('TERM_PROGRAM'),
    WT_SESSION: await $.env.get('WT_SESSION'),
    WEZTERM_PANE: await $.env.get('WEZTERM_PANE'),
    KITTY_WINDOW_ID: await $.env.get('KITTY_WINDOW_ID'),
    GNOME_TERMINAL_SCREEN: await $.env.get('GNOME_TERMINAL_SCREEN'),
    KONSOLE_VERSION: await $.env.get('KONSOLE_VERSION'),
  })
  return mod.places
}

async function change($: EngineInterface, fn: (t: Trace) => Trace | Promise<Trace>): Promise<Trace> {
  const x = io($)
  const p = await where($)
  await keepPrivate(x, p)
  return updateTrace(x, p, await $.session.id(), fn)
}

async function endRound($: EngineInterface, turn: string, answer: string): Promise<void> {
  const x = io($)
  const p = await where($)
  const session = await $.session.id()
  const t = await loadTrace(x, p, session)
  const r = t ? waiting(t, turn) : undefined
  if (!r) {
    return
  }
  const rows = await $.session.messages({ last: 200 })
  const said = replyOf(Array.isArray(rows) ? rows : [])
  const reply = said.text || answer
  const cwd = await $.session.cwd()
  const chat = await chatPath(x, p, session)
  const at = new Date().toISOString()
  const cp = await take(x, p, { repo: cwd, memory: chat ? memoryOf(chat) : '', session, key: `r${r.n}`, cut: said.cut, at })
  Object.assign(cp, { prompt: r.prompt, prompt_number: r.n })
  await change($, tr => {
    const next = finish(tr, r.n, reply, cp)
    next.folder ||= cwd
    return next
  })
}

async function ask($: EngineInterface, kind: CallKind, r: Round): Promise<Outcome> {
  const isList = kind === 'list'
  const res = await $.model.complete({
    model: MODEL,
    prompt: isList ? listPrompt(r.prompt, r.reply) : judgePrompt(r.items, r.next ?? ''),
    schema: isList ? LIST_SCHEMA : JUDGE_SCHEMA,
    maxTokens: isList ? 4096 : 1024,
    timeoutMs: TIMEOUT_MS,
  })
  if (!res.isAnswered) {
    return { ok: false, error: res.reason === 'api-error' ? `API error ${res.status}` : res.reason }
  }
  try {
    return isList
      ? { ok: true, kind: 'list', listed: parseList(res.text) }
      : { ok: true, kind: 'judge', verdicts: parseJudge(res.text) }
  } catch (err) {
    return { ok: false, error: message(err) }
  }
}

async function run($: EngineInterface, n: number, kind: CallKind): Promise<void> {
  const key = `${n}:${kind}`
  if (mod.owned.has(key)) {
    return
  }
  mod.owned.set(key, 0)
  let attempt = 0
  try {
    let r: Round | undefined
    await change($, t => {
      const cur = round(t, n)
      if (!cur || !due(cur, kind, false, Date.now())) {
        return t
      }
      const s = start(t, n, kind, new Date().toISOString())
      attempt = s.attempt
      r = round(s.trace, n)
      return s.trace
    })
    if (attempt === 0 || !r) {
      return
    }
    mod.owned.set(key, attempt)
    const outcome = await ask($, kind, r)
    await change($, t => settle(t, n, kind, attempt, outcome, new Date().toISOString()))
  } catch (err) {
    await update($, errorAtom, () => firstLine(message(err)))
  } finally {
    if (mod.owned.get(key) === attempt) {
      mod.owned.delete(key)
    }
    mod.kick = true
  }
}

async function pump($: EngineInterface): Promise<void> {
  if (mod.isPumping) {
    return
  }
  mod.isPumping = true
  try {
    const x = io($)
    const p = await where($)
    const session = await $.session.id()
    const stamp = (await x.stat(tracePath(p, session)))?.mtimeMs ?? 0
    const now = Date.now()
    if (!mod.kick && stamp === mod.pumped.stamp && now - mod.pumped.at < PUMP_EVERY) {
      return
    }
    mod.kick = false
    mod.pumped = { stamp, at: now }
    const t = await loadTrace(x, p, session)
    for (const r of t?.rounds ?? []) {
      for (const kind of KINDS) {
        if (due(r, kind, mod.owned.has(`${r.n}:${kind}`), now)) {
          void run($, r.n, kind)
        }
      }
    }
  } catch (err) {
    await update($, errorAtom, () => firstLine(message(err)))
  } finally {
    mod.isPumping = false
  }
}

function forView(t: Trace | null): Trace | null {
  return t ? { ...t, rounds: t.rounds.map(r => ({ ...r, reply: '' })) } : null
}

async function load($: EngineInterface, force = false): Promise<void> {
  if (mod.isLoading) {
    return
  }
  mod.isLoading = true
  try {
    const x = io($)
    const p = await where($)
    const shown = await read($, shownAtom)
    const session = shown?.session ?? (await $.session.id())
    const path = tracePath(p, session)
    const now = Date.now()
    const last = mod.loaded
    const isNew = session !== last.session
    const stamp = (await x.stat(path))?.mtimeMs ?? 0
    if (!force && !isNew && now - last.at < RELOAD_EVERY && stamp === last.mtime) {
      return
    }
    const trace = await loadTrace(x, p, session)
    const data: Data = { session, path, trace: forView(trace), branches: trace ? await branchesOf(x, p, session) : {} }
    const text = JSON.stringify(data)
    mod.loaded = { session, path, mtime: stamp, text, at: now }
    if (isNew || text !== last.text) {
      await update($, dataAtom, () => data)
    }
    if ((await read($, errorAtom)) !== '') {
      await update($, errorAtom, () => '')
    }
  } catch (err) {
    await update($, errorAtom, () => firstLine(message(err)))
  } finally {
    mod.isLoading = false
  }
}

async function open($: EngineInterface, session: string | null, focus: boolean): Promise<void> {
  await update($, shownAtom, () => (session === null ? null : { session }))
  await update($, overlayAtom, () => null)
  mod.isOpen = true
  await $.ui.open({ id: PANE, title: 'Decisions', backgroundColor: 'transparent', ...(focus ? { focus: true as const } : {}) })
  await load($, true)
}

async function plan($: EngineInterface, ask: BranchAsk): Promise<Overlay> {
  if (ask.round === 0) {
    return notice('Pick a round', ['Put the cursor on a round to branch from its end.'])
  }
  try {
    const p = await prepare(io($), await where($), ask.session, ask.round)
    return {
      kind: 'confirm',
      title: 'Create a branch?',
      body: planSummary(p).split('\n'),
      hint: 'y creates it · n cancels',
      plan: { session: ask.session, round: ask.round, focus: ask.focus },
    }
  } catch (err) {
    return notice("Can't branch from here", [message(err)])
  }
}

async function makeBranch($: EngineInterface, ask: BranchAsk): Promise<void> {
  let done: Overlay
  try {
    const x = io($)
    const p = await where($)
    await keepPrivate(x, p)
    const planned = await prepare(x, p, ask.session, ask.round)
    const made = await create(x, p, planned, ask.focus, await $.session.id())
    const body = [`Session ${short(planned.session)}`, `Folder: ${planned.dir}`]
    if (made.pane) {
      body.push(`tmux: a new window named ${planned.name}.`, 'The first start in a new folder may ask you to trust it.')
    } else if (made.tab) {
      body.push(`It runs in a new ${made.tab}.`, 'The first start in a new folder may ask you to trust it.')
    } else if (made.windowError) {
      body.push(`tmux could not open a window: ${made.windowError}. To start the branch:`, `  ${made.command}`)
    } else {
      body.push('No tmux, and no tab could be opened in this terminal. To start the branch:', `  ${made.command}`)
    }
    if (made.copied.length > 0) {
      body.push(`Copied from .worktreeinclude: ${made.copied.join(', ')}`)
    }
    done = notice(`Created branch ${planned.name}`, body)
  } catch (err) {
    done = notice('The branch was not made', [message(err)])
  }
  await update($, overlayAtom, () => done)
  await load($, true)
}

async function jump($: EngineInterface, n: number, item: number | undefined): Promise<void> {
  const session = await $.session.id()
  if (item !== undefined) {
    const before = await read($, highlightAtom)
    if (before && before.round === n && before.item === item) {
      await update($, highlightAtom, () => null)
      return
    }
  }
  const t = await loadTrace(io($), await where($), session)
  const r = t ? round(t, n) : undefined
  if (!r) {
    return
  }
  const listed = await $.session.messages({ last: 4096 })
  const id = 'deny' in listed || r.reply === '' ? null : replyRowId(listed, r.prompt, r.reply)
  if (!id) {
    await $.ui.toast(NOT_FOUND)
  } else {
    const moved = await $.ui.scroll({ to: { requestId: id }, block: 'start' }).catch(err => ({ deny: message(err) }))
    if ('deny' in moved && moved.deny) {
      await $.ui.toast(`${NOT_FOUND} ${moved.deny}`)
    }
  }
  const it = item === undefined ? undefined : r.items[item]
  if (item !== undefined && it) {
    await update($, highlightAtom, () => ({ session, round: n, item, quote: it.quote, context: it.context ?? [], reply: r.reply }))
  }
}

async function handle($: EngineInterface, m: Act): Promise<void> {
  switch (m.type) {
    case 'jump':
      await jump($, m.round, m.item)
      return
    case 'branch': {
      const o = await plan($, m)
      await update($, overlayAtom, () => o)
      return
    }
    case 'create': {
      const o = await read($, overlayAtom)
      if (o?.kind !== 'confirm' || !o.plan) {
        return
      }
      mod.toCreate = o.plan
      await update($, overlayAtom, () => ({
        kind: 'working',
        title: 'Making the branch…',
        body: ['The chat fork takes a few seconds. The original is not changed.'],
        hint: '',
      }))
      return
    }
    case 'close':
      await update($, overlayAtom, () => null)
      return
    case 'open': {
      const goTo = m.round !== undefined ? { goTo: { round: m.round, n: Date.now() } } : {}
      await update($, shownAtom, () => ({ session: m.session, ...goTo }))
      await update($, overlayAtom, () => null)
      await update($, highlightAtom, () => null)
      await load($, true)
      return
    }
    case 'own':
      await open($, null, false)
      return
    case 'quit':
      mod.isOpen = false
      await update($, highlightAtom, () => null)
      await $.ui.close({ id: PANE })
      return
    case 'notice':
      await update($, overlayAtom, () => notice(m.title, m.body))
      return
  }
}

async function runActs($: EngineInterface, acts: Act[]): Promise<void> {
  for (const a of acts) {
    try {
      await handle($, a)
    } catch (err) {
      await update($, overlayAtom, () => notice('Something went wrong', [message(err)]))
    }
  }
}

async function view($: EngineInterface): Promise<View> {
  const shown = await read($, shownAtom)
  const props: ViewProps = {
    data: await read($, dataAtom),
    isOwn: shown === null,
    error: await read($, errorAtom),
    overlay: await read($, overlayAtom),
    goTo: shown?.goTo ?? null,
    columns: mod.size.columns,
    rows: mod.size.rows,
  }
  return resolve(props, await read($, paneAtom), mod.size.columns, mod.size.rows)
}

async function moveTo($: EngineInterface, before: View, next: PaneState): Promise<void> {
  await update($, paneAtom, () => next)
  if (next.cur !== before.local.cur && next.cur !== '') {
    void $.ui.focus({ requestId: PANE, key: next.cur }).catch(() => undefined)
  }
}

type Span = { start: number; end: number }

function merged(spans: Span[]): Span[] {
  return [...spans]
    .sort((a, b) => a.start - b.start)
    .reduce<Span[]>((out, s) => {
      const last = out.at(-1)
      return last && s.start <= last.end ? [...out.slice(0, -1), { start: last.start, end: Math.max(last.end, s.end) }] : [...out, s]
    }, [])
}

function paragraphs(text: string): Span[] {
  const lines = text.split('\n')
  const fenced = fencedLines(lines)
  return lines
    .reduce<{ out: Span[]; at: number }>(
      ({ out, at }, line, i) => {
        const span = { start: at, end: at + line.length }
        const last = out.at(-1)
        const blank = line.trim() === '' && !fenced[i]
        const joins = last && !blank && last.end === at - 1
        return {
          out: blank ? out : joins ? [...out.slice(0, -1), { start: last.start, end: span.end }] : [...out, span],
          at: span.end + 1,
        }
      },
      { out: [], at: 0 },
    )
    .out
}

function fencedLines(lines: string[]): boolean[] {
  return lines.reduce<{ out: boolean[]; open: boolean }>(
    ({ out, open }, line) => {
      const fence = /^\s*```/.test(line)
      return { out: [...out, open || fence], open: fence ? !open : open }
    },
    { out: [], open: false },
  ).out
}


export const register: Register = (on, options) => {
  const openAtStart = options.openAtStart !== false

  on('session.start', async ($, e, next) => {
    mod.session = await $.session.id()
    await $.command.register({
      name: 'decision-trace',
      description: "Show this session's rounds and their decisions in a pane, or another session's: /decision-trace <session id>",
    })
    mod.kick = true
    $.clock.every(CHECK_EVERY, () => {
      const ask = mod.toCreate
      if (ask) {
        mod.toCreate = null
        void makeBranch($, ask)
      }
      void pump($)
      if (mod.isOpen) {
        void load($)
      }
    })
    if (openAtStart) {
      mod.isOpen = true
      void $.ui.open({ id: PANE, title: 'Decisions', backgroundColor: 'transparent' })
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const out = await next(e)
    if (e.isMeta || e.command || 'drop' in out) {
      return out
    }
    try {
      await change($, t => begin(t, out.text, new Date().toISOString()))
      mod.kick = true
    } catch (err) {
      await update($, errorAtom, () => firstLine(message(err)))
    }
    return out
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId === undefined && e.text !== '') {
      await change($, t => bind(t, e.turnId)).catch(() => undefined)
    }
    return out
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId === undefined) {
      try {
        await endRound($, e.turnId, e.answer)
        mod.kick = true
      } catch (err) {
        await update($, errorAtom, () => firstLine(message(err)))
      }
    }
    return out
  })


  on('command.run', { command: 'decision-trace' }, async ($, e) => {
    const arg = (e.args ?? '').trim()
    let session: string | null = null
    if (arg !== '') {
      try {
        session = await find(io($), await where($), arg)
      } catch (err) {
        return { text: message(err) }
      }
    }
    await open($, session, true)
    return { text: 'Decisions opened. Click the pane to use its keys; esc gives them back.' }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    mod.isOpen = false
    await update($, highlightAtom, () => null)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const lit = await read($, highlightAtom)
    if (!lit || e.props.isSummary || lit.session !== mod.session || !within(lit.reply, e.props.text)) {
      return next(e)
    }
    const text = e.props.text
    const spans = merged([lit.quote, ...(lit.context ?? [])].flatMap(q => locate(text, q) ?? []))
    if (spans.length === 0) {
      return next(e)
    }
    const wordwise = await $.state.get({ plugin: 'wordwise-cc', key: 'drawsReplies' }).catch(() => ({ value: undefined }))
    if (e.surface === 'terminal' && e.viewport?.isFullscreen === true && wordwise.value === true) {
      const bright = spans.flatMap(s => text.slice(s.start, s.end).split(/\n\s*\n/)).map(w => w.trim()).filter(w => w !== '')
      return $.ui.render({ plugin: 'wordwise-cc', component: 'reply', props: { text, isFirstOfReply: e.props.isFirstOfReply, onScreen: e.props.onScreen ?? null, bright } })
    }
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const parts = paragraphs(text)
    const body = (
      <Box flexDirection="column" flexGrow={1}>
        {parts.flatMap((p, k) => [
          ...(k > 0 ? [<Text key={`g${k}`}> </Text>] : []),
          <Markdown key={`m${k}`} text={text.slice(p.start, p.end)} dimColor={!spans.some(s => s.start < p.end && s.end > p.start)} />,
        ])}
      </Box>
    )
    return e.props.isFirstOfReply ? (
      <Box flexDirection="row">
        <Text>● </Text>
        {body}
      </Box>
    ) : (
      <Box flexDirection="row" paddingLeft={2}>
        {body}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const data = await read($, dataAtom)
    const error = await read($, errorAtom)
    const overlay = await read($, overlayAtom)
    const shown = await read($, shownAtom)
    const columns = e.props.bodyColumns
    const rows = e.props.scroll.bodyRows
    if (e.surface === 'terminal' || e.surface === 'desktop') {
      mod.size = { columns, rows }
      const { Box, Button, Text } = $.ui.resolve(e)
      const props: ViewProps = {
        data,
        isOwn: shown === null,
        error,
        overlay,
        goTo: shown?.goTo ?? null,
        columns,
        rows,
      }
      const v = resolve(props, await read($, paneAtom), columns, rows)
      const draw = (line: Line, key: string) => (
        <Text key={key} wrap="truncate">
          {line.length === 0
            ? ' '
            : line.map((p, k) => (
                <Text
                  key={`${key}.${k}`}
                  {...(p.style.color ? { color: p.style.color } : {})}
                  {...(p.style.bold ? { bold: true } : {})}
                  {...(p.style.dim ? { dimColor: true } : {})}
                  {...(p.style.underline ? { underline: true } : {})}
                >
                  {printable(p.text)}
                </Text>
              ))}
        </Text>
      )
      return (
        <Box flexDirection="column" width={columns} height={rows}>
          {blocks(v).map((b, k) =>
            'press' in b ? (
              <Button
                key={b.press}
                plain
                {...(b.press === v.local.cur ? { autoFocus: true as const } : {})}
                onPress={async () => {
                  const now = await view($)
                  const { local, acts } = pressed(now, b.press)
                  await update($, paneAtom, () => local)
                  await runActs($, acts)
                }}
              >
                <Box flexDirection="column">{b.lines.map((l, j) => draw(l, `${b.press}.${j}`))}</Box>
              </Button>
            ) : (
              draw(b.line, `l${k}`)
            ),
          )}
        </Box>
      )
    }
    const { Box, Text } = $.ui.resolve(e)
    const text =
      data?.trace?.rounds.map(r => `${r.n}. ${r.title || r.prompt.split('\n')[0]}`).join('\n') || 'No rounds yet.'
    return (
      <Box flexDirection="column">
        <Text>{printable(error || text)}</Text>
      </Box>
    )
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.ctrl || e.meta) {
      return next(e)
    }
    const before = await view($)
    const { local, acts, taken } = onKey(before, e.key)
    if (!taken) {
      if (local !== before.local) {
        await update($, paneAtom, () => local)
      }
      return next(e)
    }
    await moveTo($, before, local)
    void runActs($, acts)
    return {}
  })

  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.element) {
      const now = await view($)
      const local = focused(now, e.element)
      if (local.cur !== now.local.cur) {
        await update($, paneAtom, () => local)
      }
    }
    return next(e)
  })
}
