// A branch from the end of a round: what it would start with, and the commands
// that make it. dev/real-git.spec.ts makes one against real git.
import { describe, expect, test } from 'claude-code/testing'

import type { Trace } from '../types'
import { create, prepare, slug, summary } from '../hooks/branch'
import { tracePath } from '../hooks/files'
import { begin, bind, finish, newTrace, settle, start } from '../hooks/rounds'
import { HOME, ok, World } from './fake'

const at = '2026-09-29T15:00:00.000Z'
const STATE = HOME.state

function rounds(): Trace {
  let t = newTrace('s1')
  t.folder = '/w/crm'
  t = finish(bind(begin(t, 'Use FastAPI', at), 'turn-1'), 1, 'FastAPI or Flask? I would pick FastAPI.', {
    cut: 'row-7', prompt: 'Use FastAPI', prompt_number: 1,
    repo: '/w/crm', commit: 'snap1', ref: 'refs/decision-trace/checkpoints/s1/r1',
    memory: `${STATE}/checkpoints/s1/r1/memory`, at,
  })
  const s = start(t, 1, 'list', at)
  t = settle(s.trace, 1, 'list', s.attempt, {
    ok: true,
    kind: 'list',
    listed: { title: 'Pick the API framework.', items: [{ title: 'FastAPI or Flask', quote: 'FastAPI or Flask?', kind: 'choice', options: ['FastAPI', 'Flask'], mark: 'open' }] },
  }, at)
  t = finish(bind(begin(t, 'Add Redis for caching', at), 'turn-2'), 2, 'Added Redis.', undefined)
  t = begin(t, 'Inherited round', at)
  return t
}

function world(t: Trace = rounds()): World {
  const w = new World({
    [tracePath(HOME, 's1')]: JSON.stringify(t),
    [`${STATE}/checkpoints/s1/r1/memory/MEMORY.md`]: '- likes short answers',
    '/w/crm/.worktreeinclude': '.env\n',
    '/w/crm/.env': 'SECRET=1\n',
    '/home/u/.claude/sessions/41.json': '{"sessionId":"s1","tmux":"work:@1.%5"}',
  })
  w.script = (argv, init) => {
    const a = argv.join(' ')
    if (a.includes('rev-parse --verify --quiet snap1^')) return ok('head1\n')
    if (a.includes('ls-files')) return ok('.env\n')
    if (argv[0] === 'claude' && argv[1] === '-p') {
      // The fork saves the branch's chat in the branch's own project folder.
      const id = argv[argv.indexOf('--session-id') + 1]
      w.put(`/home/u/.claude/projects/-branch/${id}.jsonl`, '')
      return ok('Branch ready.')
    }
    if (argv[0] === 'tmux' && argv[1] === 'new-window') return ok('%9\n')
    return undefined
  }
  return w
}

describe('branch', () => {
  test("names come from the round's title", () => {
    expect(slug('Pick the API framework.')).toBe('pick-the-api-framework')
    expect(slug('!!!')).toBe('branch')
  })

  test('prepare works out what the branch starts with, and changes nothing', async () => {
    const w = world()
    const files = w.files.size
    const plan = await prepare(w.io, HOME, 's1', 1)
    expect(plan).toMatchObject({
      name: 'pick-the-api-framework',
      repo: '/w/crm',
      worktree: `${STATE}/worktrees/crm/pick-the-api-framework`,
      dir: `${STATE}/worktrees/crm/pick-the-api-framework`,
      memory: 1,
      cut: { uuid: 'row-7', prompt: 'Use FastAPI', promptNumber: 1 },
      warnings: [],
    })
    expect(plan.trace.session_id).toBe(plan.session)
    expect(plan.trace.rounds.map(r => r.prompt)).toEqual(['Use FastAPI'])
    expect(plan.trace.rounds[0]?.next).toBeUndefined()
    expect(plan.trace.rounds[0]?.checkpoint?.cut).toBeUndefined()
    expect(plan.trace.branch).toMatchObject({
      name: 'pick-the-api-framework', from_session: 's1', from_round: 1, inherited: 1,
      statement: 'Pick the API framework.', cut_message: 'row-7', commit: 'snap1',
    })
    expect(summary(plan)).toContain('Branch from:  round 1, Pick the API framework.')
    expect(summary(plan)).toContain('Chat:         up to the end of round 1, after your message "Use FastAPI"')
    expect(w.files.size).toBe(files)
    expect(w.runs).toHaveLength(0)
  })

  test('prepare refuses a round with no moment to go back to', async () => {
    const w = world()
    await expect(prepare(w.io, HOME, 's1', 2)).rejects.toThrow('this round has no checkpoint')
    await expect(prepare(w.io, HOME, 's1', 3)).rejects.toThrow('round 3 has not ended yet')
    await expect(prepare(w.io, HOME, 's1', 9)).rejects.toThrow('there is no round 9')
    await expect(prepare(w.io, HOME, 's9', 1)).rejects.toThrow('no rounds for session')
  })

  test('a round a branch inherited is branched from in the session it came from', async () => {
    const w = world()
    const plan = await prepare(w.io, HOME, 's1', 1)
    w.put(tracePath(HOME, plan.session), JSON.stringify(plan.trace))
    await expect(prepare(w.io, HOME, plan.session, 1)).rejects.toThrow('branch from it there')
  })

  test('with no code checkpoint, the branch works in the same folder, and says so', async () => {
    const t = rounds()
    const r = t.rounds[0]!
    r.checkpoint = { cut: 'row-7', prompt: 'Use FastAPI', prompt_number: 1, at, missing: 'code not saved: the folder is not a git repository' }
    const plan = await prepare(world(t).io, HOME, 's1', 1)
    expect(plan.worktree).toBe('')
    expect(plan.dir).toBe('/w/crm')
    expect(plan.warnings[0]).toContain('Exact code state unavailable')
    expect(plan.trace.branch?.missing).toBe('not exact: code')
    expect(summary(plan)).toContain('Code:         not available')
  })

  test('create makes the worktree, forks the chat, copies memory, saves the rounds, and opens a tmux window', async () => {
    const w = world()
    const plan = await prepare(w.io, HOME, 's1', 1)
    const made = await create(w.io, HOME, plan, false)
    const wt = plan.worktree
    expect(made).toEqual({ pane: '%9', tab: '', command: '', copied: ['.env'], windowError: '' })
    const git = w.ran('git').map(r => r.argv.slice(1).join(' '))
    expect(git).toContain(`-C /w/crm worktree add --detach ${wt} head1`)
    expect(git).toContain(`-C ${wt} read-tree -u --reset snap1`)
    expect(git).toContain(`-C ${wt} reset --quiet`)
    expect(w.ran('cp', '-R', '/w/crm/.env', `${wt}/.env`)).toHaveLength(1)
    const fork = w.ran('claude', '-p')[0]
    expect(fork?.argv).toContain('--fork-session')
    // The fork re-reads the whole chat, so it runs with no tools at all.
    expect(fork?.argv.slice(fork.argv.indexOf('--tools'), fork.argv.indexOf('--tools') + 2)).toEqual(['--tools', ''])
    expect(fork?.argv.slice(fork.argv.indexOf('--resume-session-at'), fork.argv.indexOf('--resume-session-at') + 2)).toEqual(['--resume-session-at', 'row-7'])
    expect(fork?.init?.cwd).toBe(wt)
    expect(w.ran('cp', '-R', `${STATE}/checkpoints/s1/r1/memory`, '/home/u/.claude/projects/-branch/memory')).toHaveLength(1)
    expect(w.json(tracePath(HOME, plan.session)).branch.from_round).toBe(1)
    const win = w.ran('tmux', 'new-window')[0]?.argv ?? []
    expect(win.slice(0, 9)).toEqual(['tmux', 'new-window', '-d', '-t', 'work:', '-c', wt, '-n', 'pick-the-api-framework'])
    expect(win.at(-1)).toContain(`'claude' '--resume' '${plan.session}'`)
  })

  test('a session asked from inside tmux opens the branch there too', async () => {
    const w = world()
    w.files.delete('/home/u/.claude/sessions/41.json') // the original Claude is not running
    w.put('/home/u/.claude/sessions/77.json', '{"sessionId":"s2","tmux":"other:@3.%1"}')
    const plan = await prepare(w.io, HOME, 's1', 1)
    expect((await create(w.io, HOME, plan, false, 's2')).pane).toBe('%9')
    expect(w.ran('tmux', 'new-window')[0]?.argv.slice(3, 5)).toEqual(['-t', 'other:'])
  })

  test('with no tmux, it opens a tab in iTerm2', async () => {
    const w = world()
    w.files.delete('/home/u/.claude/sessions/41.json')
    const plan = await prepare(w.io, HOME, 's1', 1)
    const made = await create(w.io, { ...HOME, terminal: 'iterm' }, plan, false)
    expect(made).toMatchObject({ pane: '', tab: 'iTerm2 tab', command: '' })
    const script = w.ran('osascript')[0]?.argv[2] ?? ''
    expect(script).toContain('tell w to create tab with default profile')
    expect(script).toContain(`write text "cd '${plan.dir}' && 'claude' '--resume' '${plan.session}'`)
    expect(w.ran('tmux', 'new-window')).toHaveLength(0)
  })

  test('with no tmux, it opens a tab in Windows Terminal, WezTerm, GNOME Terminal, or Konsole', async () => {
    for (const [terminal, first] of [
      ['windows-terminal', ['wt', '-w', '0', 'new-tab']],
      ['wezterm', ['wezterm', 'cli', 'spawn', '--cwd']],
      ['gnome-terminal', ['gnome-terminal', '--tab']],
      ['konsole', ['konsole', '--new-tab']],
    ] as const) {
      const w = world()
      w.files.delete('/home/u/.claude/sessions/41.json')
      const plan = await prepare(w.io, HOME, 's1', 1)
      const made = await create(w.io, { ...HOME, terminal }, plan, false)
      expect(made.tab).not.toBe('')
      const run = w.runs.find(r => r.argv[0] === first[0])
      expect(run?.argv.slice(0, first.length)).toEqual([...first])
      expect(run?.argv).toContain(plan.session)
      expect(run?.argv).not.toContain('cmd') // nothing reads the folder names as commands
    }
  })

  test('with no tmux and a tab that does not open, it says how to start the branch', async () => {
    const w = world()
    w.files.delete('/home/u/.claude/sessions/41.json')
    const base = w.script
    w.script = (argv, init) => (argv[0] === 'kitty' ? { exitCode: 1, stderr: 'Remote control is disabled' } : base(argv, init))
    const plan = await prepare(w.io, HOME, 's1', 1)
    const made = await create(w.io, { ...HOME, terminal: 'kitty' }, plan, false)
    expect(made.tab).toBe('')
    expect(made.pane).toBe('')
    expect(made.command).toBe(`cd '${plan.dir}' && 'claude' '--resume' '${plan.session}' '-n' 'pick-the-api-framework' '--append-system-prompt' '${plan.trace.branch ? `This session is a branch named pick-the-api-framework. Its files are in ${plan.worktree}. The folder /w/crm belongs to the original session: never change files there.` : ''}'`)
  })

  test('a failed fork removes the new folder again', async () => {
    const w = world()
    const base = w.script
    w.script = (argv, init) => (argv[0] === 'claude' ? { exitCode: 1, stderr: 'No conversation found' } : base(argv, init))
    const plan = await prepare(w.io, HOME, 's1', 1)
    await expect(create(w.io, HOME, plan, false)).rejects.toThrow('the chat: claude: exit 1: No conversation found')
    expect(w.ran('git', '-C', '/w/crm', 'worktree', 'remove', '--force', plan.worktree)).toHaveLength(1)
  })
})
