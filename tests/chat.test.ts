import type { SessionMessage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { chatPath, drawnId, memoryOf, replyOf, replyRowId, tmuxSessionOf } from '../hooks/chat'
import { HOME, World } from './fake'

const m = (role: 'user' | 'assistant', text: string, extra: Partial<SessionMessage> = {}): SessionMessage => ({ role, text, toolUses: [], ...extra })

describe("a round's reply, from the chat as Claude Code holds it", () => {
  test("joins Claude's texts after the last typed message, and cuts at its last row", () => {
    const messages = [
      m('user', 'Build an API', { uuid: 'u1' }),
      m('assistant', 'Old reply.', { uuid: 'a1' }),
      m('user', 'Plan the pane', { uuid: 'u2' }),
      m('assistant', 'Let me look.', { uuid: 'a2' }),
      m('user', '', { uuid: 'u3', toolResults: [{ tool_use_id: 't', text: 'ok', isError: false } as never] }),
      m('assistant', '', { uuid: 'a3' }),
      m('user', '<system-reminder>a note</system-reminder>', { uuid: 'u4' }),
      m('assistant', 'Keep the tree, or replace it?', { uuid: 'a4' }),
    ]
    expect(replyOf(messages)).toEqual({ text: 'Let me look.\n\nKeep the tree, or replace it?', cut: 'a4' })
  })

  test('a chat with no reply yet gives nothing', () => {
    expect(replyOf([m('user', 'Plan the pane', { uuid: 'u1' })])).toEqual({ text: '', cut: '' })
    expect(replyOf([])).toEqual({ text: '', cut: '' })
  })

  test('a row with no id is no cut', () => {
    expect(replyOf([m('user', 'Hi'), m('assistant', 'Hello.')])).toEqual({ text: 'Hello.', cut: '' })
  })
})

describe('where a reply is drawn in the chat', () => {
  const messages = [
    m('user', 'go', { uuid: 'u1' }),
    m('assistant', 'First probe line.', { uuid: '9981100d-d0ea-4519-bcc5-8702f09d46b6' }),
    m('user', 'Plan the pane', { uuid: 'u2' }),
    m('assistant', '', { uuid: 'a2', toolUses: [{ id: 't1' } as never] }),
    m('user', '', { uuid: 'u3', toolResults: [{ tool_use_id: 't1', text: 'ok', isError: false } as never] }),
    m('assistant', 'Now a test that pins the layout down.', { uuid: 'aa000001-0000-4000-8000-8702f09d46b6' }),
    m('assistant', '', { uuid: 'a5', toolUses: [{ id: 't2' } as never] }),
    m('user', '', { uuid: 'u6', toolResults: [{ tool_use_id: 't2', text: 'ok', isError: false } as never] }),
    m('assistant', 'Both changes are in.', { uuid: '7e979b8f-4fc1-4e72-860f-8702f09d46b6' }),
    m('assistant', 'Keep the tree, or replace it?', { uuid: '21d6ea28-c3c7-4a11-b0de-241b7f962982' }),
    m('user', 'go', { uuid: 'u4' }),
    m('assistant', 'Second probe line.', { uuid: '3c6a3d1f-c620-4cbd-98f8-4a94d6e94c0c' }),
  ]

  test("finds the start of the final answer, after the last tool call, and zeroes the last part of its id", () => {
    expect(replyRowId(messages, 'Plan the pane', 'Now a test that pins the layout down.\n\nBoth changes are in.\n\nKeep the tree, or replace it?')).toBe('7e979b8f-4fc1-4e72-860f-000000000000')
  })

  test('tells two rounds with the same message apart by their reply', () => {
    expect(replyRowId(messages, 'go', 'Second probe line.')).toBe('3c6a3d1f-c620-4cbd-98f8-000000000000')
    expect(replyRowId(messages, 'go', 'First probe line.')).toBe('9981100d-d0ea-4519-bcc5-000000000000')
  })

  test('a reply that is not in the chat gives nothing', () => {
    expect(replyRowId(messages, 'Plan the pane', 'Something else entirely.')).toBeNull()
    expect(replyRowId([], 'Plan the pane', 'Both changes are in.')).toBeNull()
  })

  test('a round that ends on a tool call jumps to the last text in it', () => {
    const cut = [
      m('user', 'Run it', { uuid: 'u1' }),
      m('assistant', 'Running the tests.', { uuid: 'bb000001-0000-4000-8000-8702f09d46b6' }),
      m('assistant', 'Still running.', { uuid: 'bb000002-0000-4000-8000-8702f09d46b6' }),
      m('assistant', '', { uuid: 'a3', toolUses: [{ id: 't1' } as never] }),
    ]
    expect(replyRowId(cut, 'Run it', 'Running the tests.\n\nStill running.')).toBe('bb000002-0000-4000-8000-000000000000')
  })

  test('zeroes only the last part of an id', () => {
    expect(drawnId('d6142515-6ff1-4035-b5f0-0264d9f7d950')).toBe('d6142515-6ff1-4035-b5f0-000000000000')
  })
})

describe("Claude Code's files", () => {
  test('finds a chat file and its memory folder; reads which tmux session a Claude runs in', async () => {
    const w = new World({
      '/home/u/.claude/projects/-w-crm/s1.jsonl': '',
      '/home/u/.claude/projects/-w-other/s2.jsonl': '',
      '/home/u/.claude/sessions/41.json': '{"pid":41,"sessionId":"s1","tmux":"work:@1.%5"}',
      '/home/u/.claude/sessions/42.json': '{"pid":42',
    })
    expect(await chatPath(w.io, HOME, 's1')).toBe('/home/u/.claude/projects/-w-crm/s1.jsonl')
    expect(await chatPath(w.io, HOME, 's9')).toBeNull()
    expect(memoryOf('/home/u/.claude/projects/-w-crm/s1.jsonl')).toBe('/home/u/.claude/projects/-w-crm/memory')
    expect(await tmuxSessionOf(w.io, HOME, 's1')).toBe('work')
    expect(await tmuxSessionOf(w.io, HOME, 's2')).toBe('')
  })
})
