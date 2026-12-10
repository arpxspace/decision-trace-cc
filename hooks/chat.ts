// What a branch needs from Claude Code's own files: a session's chat file,
// where to cut it, and which tmux session a Claude runs in. None of these
// formats are documented; they were read from Claude Code 2.1.28x.
import type { SessionMessage } from 'claude-code'
import type { IO, Places } from './files'
import { join } from './files'
import { within } from './rounds'

export type Cut = {
  uuid: string
  promptNumber: number
  prompt: string
}

/** A session's chat file: <claude>/projects/<folder>/<id>.jsonl, or null. */
export async function chatPath(io: IO, p: Places, session: string): Promise<string | null> {
  const projects = join(p.claude, 'projects')
  let folders
  try {
    folders = await io.list(projects)
  } catch {
    return null
  }
  for (const f of folders) {
    if (f.kind !== 'dir') {
      continue
    }
    const path = join(projects, f.name, `${session}.jsonl`)
    if (await io.stat(path)) {
      return path
    }
  }
  return null
}

/** Claude's memory folder for the project a session runs in: next to its chat. */
export function memoryOf(chat: string): string {
  const i = Math.max(chat.lastIndexOf('/'), chat.lastIndexOf('\\'))
  return join(chat.slice(0, i), 'memory')
}

/** Text the user typed, not a tool result or a slash command (those are wrapped in tags). */
function typed(m: SessionMessage): string {
  const text = m.text.trim()
  if (m.role !== 'user' || (m.toolResults?.length ?? 0) > 0 || text === '' || text.startsWith('<')) {
    return ''
  }
  return text
}

export function replyRowId(messages: readonly SessionMessage[], prompt: string, reply: string): string | null {
  const asked = prompt.trim()
  const starts = messages.flatMap((m, i) => (typed(m) === asked ? [i] : []))
  for (const from of starts) {
    const after = messages.slice(from + 1)
    const end = after.findIndex(m => typed(m) !== '')
    const round = end === -1 ? after : after.slice(0, end)
    const texts = round.flatMap((m, i) => (m.role === 'assistant' && m.text.trim() !== '' && m.uuid && within(reply, m.text) ? [i] : []))
    if (texts.length === 0) {
      continue
    }
    const lastTool = round.findLastIndex(m => m.role === 'assistant' && m.toolUses.length > 0)
    const answer = texts.find(i => i > lastTool) ?? (texts.at(-1) as number)
    return drawnId(round[answer]?.uuid as string)
  }
  return null
}

export const drawnId = (uuid: string) => uuid.replace(/[0-9a-f]{12}$/i, '000000000000')

export function replyOf(messages: readonly SessionMessage[]): { text: string; cut: string } {
  let from = messages.length - 1
  while (from >= 0 && typed(messages[from] as SessionMessage) === '') {
    from--
  }
  const after = messages.slice(from + 1).filter(m => m.role === 'assistant')
  const text = after.map(m => m.text.trim()).filter(Boolean).join('\n\n')
  const cut = [...after].reverse().find(m => m.uuid)?.uuid ?? ''
  return { text, cut }
}

// ---- which tmux session a Claude runs in ----

/** The tmux session of a running Claude session, from its session file, or "". */
export async function tmuxSessionOf(io: IO, p: Places, session: string): Promise<string> {
  const dir = join(p.claude, 'sessions')
  let files
  try {
    files = await io.list(dir)
  } catch {
    return ''
  }
  for (const f of files) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) {
      continue
    }
    try {
      const s = JSON.parse(await io.read(join(dir, f.name))) as { sessionId?: string; tmux?: string }
      // tmux is "session:@window.%pane".
      if (s.sessionId === session && s.tmux) {
        return s.tmux.split(':')[0] ?? ''
      }
    } catch {
      // a Claude that is starting may have only half written its file
    }
  }
  return ''
}
