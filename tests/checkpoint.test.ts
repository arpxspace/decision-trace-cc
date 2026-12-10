// A checkpoint: the git commands that snapshot the working folder without
// touching the user's work, and the memory copy. dev/real-git.spec.ts runs the
// same code against real git.
import { describe, expect, test } from 'claude-code/testing'

import { REF_PREFIX, take } from '../hooks/checkpoint'
import { fail, HOME, ok, World } from './fake'

const at = '2026-09-29T15:00:00.000Z'

/** A repo at /w/crm whose git answers like a real one. */
function repo(files: Record<string, string> = {}): World {
  const w = new World({ '/w/crm/.git/index': 'DIRC', ...files })
  w.script = argv => {
    const a = argv.join(' ')
    if (a.includes('--show-toplevel')) return ok('/w/crm\n')
    if (a.includes('--git-path index')) return ok('/w/crm/.git/index\n')
    if (a.includes('write-tree')) return ok('tree1\n')
    if (a.includes('HEAD^{commit}')) return ok('head1\n')
    if (a.includes('commit-tree')) return ok('commit1\n')
    return undefined
  }
  return w
}

describe('checkpoint', () => {
  test('snapshots the folder from a copy of the index, under a hidden ref named for the round', async () => {
    const w = repo({ '/home/u/.claude/projects/-w-crm/memory/MEMORY.md': '- likes short answers' })
    const cp = await take(w.io, HOME, { repo: '/w/crm/src', memory: '/home/u/.claude/projects/-w-crm/memory', session: 's1', key: 'r2', cut: 'row-7', at })
    expect(cp).toEqual({
      at,
      cut: 'row-7',
      repo: '/w/crm',
      commit: 'commit1',
      ref: `${REF_PREFIX}s1/r2`,
      memory: '/home/u/.local/state/decision-trace/checkpoints/s1/r2/memory',
    })
    // The index copy goes to a folder of its own, which is removed after.
    const cp1 = w.ran('cp', '-R', '/w/crm/.git/index')[0]
    const tmpIndex = cp1?.argv[3] ?? ''
    expect(tmpIndex).toMatch(/^\/home\/u\/\.local\/state\/decision-trace\/tmp\/[0-9a-f-]+\/index$/)
    const add = w.runs.find(r => r.argv.includes('add'))
    expect(add?.argv).toEqual(['git', '-C', '/w/crm', 'add', '--all', '--', '.', ':(exclude).claude/worktrees'])
    expect(add?.init?.env).toEqual({ GIT_INDEX_FILE: tmpIndex })
    expect(w.runs.find(r => r.argv.includes('commit-tree'))?.argv).toEqual([
      'git', '-C', '/w/crm', '-c', 'user.name=decision-trace', '-c', 'user.email=decision-trace@localhost',
      'commit-tree', '--no-gpg-sign', '-m', 'decision-trace checkpoint: session s1, r2', '-p', 'head1', 'tree1',
    ])
    expect(w.runs.find(r => r.argv.includes('update-ref'))?.argv.slice(-2)).toEqual([`${REF_PREFIX}s1/r2`, 'commit1'])
    expect(w.ran('rm', '-rf').map(r => r.argv[2])).toContain(tmpIndex.replace(/\/index$/, ''))
    // The memory folder is copied whole.
    expect(w.ran('cp', '-R', '/home/u/.claude/projects/-w-crm/memory')).toHaveLength(1)
  })

  test('says what it could not save, and saves the rest', async () => {
    const w = new World()
    w.script = argv => (argv.includes('--show-toplevel') ? fail('fatal: not a git repository') : undefined)
    const cp = await take(w.io, HOME, { repo: '/tmp/x', memory: '', session: 's1', key: 'r1', cut: '', at })
    expect(cp).toEqual({ at, missing: 'chat position unknown: the round had no chat row; code not saved: the folder is not a git repository' })
  })

  test('a repo with no commits yet has no index and no parent', async () => {
    const w = repo()
    w.files.delete('/w/crm/.git/index')
    const base = w.script
    w.script = (argv, init) => (argv.join(' ').includes('HEAD^{commit}') ? fail('', 1) : base(argv, init))
    const cp = await take(w.io, HOME, { repo: '/w/crm', memory: '', session: 's1', key: 'r1', cut: 'row-1', at })
    expect(cp.commit).toBe('commit1')
    expect(w.ran('cp')).toHaveLength(0)
    expect(w.runs.find(r => r.argv.includes('commit-tree'))?.argv).not.toContain('-p')
  })
})
