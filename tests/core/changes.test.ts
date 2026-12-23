import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { capture, compare } from '../../src/worker/changes'
import { blankFlow, defaultRule, newNode } from '../../src/flow'
import { createRun, Engine } from '../../src/worker/engine'
import { runCommand } from '../../src/worker/command'
import type { Run } from '../../src/protocol'

async function repository(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'orca-flow-diff-'))
  t.after(async () => {
    assert.equal(dirname(resolve(base)), resolve(tmpdir()))
    assert.ok(basename(base).startsWith('orca-flow-diff-'))
    await rm(base, { recursive: true, force: true })
  })
  const path = join(base, 'repo')
  await mkdir(path)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.hooksPath=' + join(base, 'no-hooks'),
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: path, windowsHide: true },
    )
  git('init', '-q', '-b', 'main')
  const write = (name: string, text: string | Buffer) => writeFile(join(path, name), text)
  const tree = { path, name: 'test', project: 'test', branch: 'main', id: 'tree' }
  const take = () => capture(tree)
  const index = () => readFile(join(path, '.git', 'index'))
  return { base, tree, git, write, take, index }
}

test(
  'run a real command and a failing test through a condition, then resume an approval snapshot',
  { timeout: 20000 },
  async (t) => {
    const { tree, git, write, index } = await repository(t)
    await write('calc.txt', 'base\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    await write('calc.txt', 'before run\n')
    const unchanged = await index()
    const flow = blankFlow()
    flow.nodes.push(
      {
        ...newNode('command', 0, 0, 'build'),
        kind: 'command',
        command: `node -e "require('fs').writeFileSync('calc.txt','after run\\n')"`,
        timeout: 10,
        onFailure: 'stop',
      },
      {
        ...newNode('test', 0, 0, 'tests'),
        kind: 'test',
        command: `node -e "console.error('assertion failed');process.exitCode=2"`,
        timeout: 10,
        onFailure: 'branch',
      },
      {
        ...newNode('condition', 0, 0, 'route'),
        kind: 'condition',
        mode: 'all',
        rules: [{ ...defaultRule(), field: 'exitCode', op: 'eq', value: '0' }],
      },
      newNode('approval', 0, 0, 'human'),
    )
    flow.edges = [
      { source: 'start', port: 'next', target: 'build' },
      { source: 'build', port: 'next', target: 'tests' },
      { source: 'tests', port: 'next', target: 'route' },
      { source: 'route', port: 'yes', target: 'end' },
      { source: 'route', port: 'no', target: 'human' },
      { source: 'human', port: 'approve', target: 'end' },
    ]
    const chat = {
      launch: async () => assert.fail(),
      send: async () => assert.fail(),
      poll: async () => assert.fail(),
      checkBinding: async () => assert.fail(),
    }
    const run = createRun(
      flow,
      tree,
      { head: 'base', branch: 'main', total: 1, changes: [' M calc.txt'], fingerprint: 'x' },
      'verify',
    )
    const gate = Promise.withResolvers<Run>()
    const engine = new Engine(
      run,
      chat,
      async (snapshot) => {
        if (snapshot.status === 'waiting') gate.resolve(snapshot)
        if (snapshot.status === 'failed' || snapshot.status === 'completed')
          gate.reject(Error(JSON.stringify(snapshot.events)))
      },
      undefined,
      {
        command: (w, n, signal) => runCommand(w.path, n.command, n.timeout, signal),
        track: async (w) => {
          const before = await capture(w)
          return async () => compare(before, await capture(w))
        },
      },
    )
    await engine.start()
    const saved = JSON.parse(JSON.stringify(await gate.promise)) as Run
    assert.equal(saved.current, 'human')
    assert.match(saved.steps[1].changes!.files[0].diff!, /-before run\n\+after run/)
    assert.equal(saved.steps[2].command?.code, 2)
    assert.equal(saved.steps[2].status, 'nonzero')
    assert.deepEqual(saved.steps[2].changes?.files, [])
    assert.match(saved.steps[4].output, /assertion failed/)
    const done = Promise.withResolvers<Run>()
    const restored = new Engine(saved, chat, async (r) => {
      if (r.status === 'completed') done.resolve(r)
    })
    await restored.recover()
    await restored.control({ id: saved.id, action: 'approve', revision: saved.revision })
    assert.equal((await done.promise).steps.length, 6)
    assert.deepEqual(await index(), unchanged)
  },
)

test('compare only the step against already edited, staged and untracked contents', async (t) => {
  const { git, write, take, index } = await repository(t)
  for (const name of ['prior.txt', 'staged.txt', 'unrelated.txt', 'index.txt'])
    await write(name, 'initial\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  await write('prior.txt', 'user edit\n')
  await write('staged.txt', 'prior staged\n')
  git('add', 'staged.txt')
  await write('index.txt', 'to stage\n')
  await write('unrelated.txt', 'do not show\n')
  await write('new.txt', 'user file\n')
  const oldIndex = await index()
  const before = await take()
  assert.deepEqual(await index(), oldIndex)
  await write('prior.txt', 'agent edit\n')
  await write('staged.txt', 'restaged\n')
  await write('new.txt', 'agent file\n')
  git('add', 'staged.txt', 'index.txt')
  const newIndex = await index()
  const after = await take()
  const result = await compare(before, after)
  assert.deepEqual(await index(), newIndex)
  assert.deepEqual(await compare(after, await take()), { files: [] })
  assert.equal(result.warning, undefined)
  assert.deepEqual(result.files.map((f) => f.path).sort(), [
    'index.txt',
    'new.txt',
    'prior.txt',
    'staged.txt',
  ])
  const file = (name: string) => result.files.find((f) => f.path === name)!
  assert.match(file('prior.txt').diff!, /-user edit\n\+agent edit/)
  assert.match(file('staged.txt').diff!, /-prior staged\n\+restaged/)
  assert.equal(file('staged.txt').before, 'M ')
  assert.equal(file('new.txt').before, '??')
  assert.match(file('new.txt').diff!, /-user file\n\+agent file/)
  assert.equal(file('index.txt').diff, undefined)
  assert.match(file('index.txt').note!, /暂存区/)
  assert.doesNotMatch(JSON.stringify(result), /initial|do not show/)
})

test('clean HEAD blobs, deleted and recreated paths, ignored paths and Windows newlines', async (t) => {
  const { git, write, tree, take } = await repository(t)
  await write('.gitignore', 'ignored.txt\n')
  await write('删除.txt', 'deleted\n')
  await write('same.txt', 'original\n')
  await write(' --中文 空格.txt', 'unchanged\nold\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  const before = await take()
  await unlink(join(tree.path, '删除.txt'))
  await write(' --中文 空格.txt', 'unchanged\r\nnew\r\n')
  await write('ignored.txt', 'excluded\n')
  await write('new.txt', 'added\n')
  await write('empty.txt', '')
  git('add', 'new.txt', '删除.txt')
  git('rm', '-q', 'same.txt')
  await write('same.txt', 'recreated\n')
  const after = await take()
  const { files } = await compare(before, after)
  assert.equal(files.length, 5)
  const file = (name: string) => files.find((f) => f.path === name)!
  assert.equal(file('删除.txt').status, 'D')
  assert.match(file('删除.txt').diff!, /-deleted/)
  assert.equal(file('new.txt').status, 'A')
  assert.match(file('new.txt').diff!, /\+added/)
  assert.match(file('same.txt').diff!, /-original\n\+recreated/)
  assert.equal(file('empty.txt').note, '空文件')
  assert.match(file(' --中文 空格.txt').diff!, /-old\n\+new/)
  assert.doesNotMatch(file(' --中文 空格.txt').diff!, /-unchanged/)
  const undo = await compare(after, before)
  assert.match(undo.files.find((f) => f.path === '删除.txt')!.diff!, /\+deleted/)
  assert.match(undo.files.find((f) => f.path === 'new.txt')!.diff!, /-added/)
  git('commit', '-qm', 'another head')
  const changed = await compare(before, await take())
  assert.match(changed.warning!, /HEAD/)
  assert.deepEqual(changed.files, [])
})

test('omit binary, large and linked content, keep unrelated files outside the repository private', async (t) => {
  const { tree, base, git, take, write } = await repository(t)
  await write('old-large.txt', 'a'.repeat(256 * 1024 + 1))
  await write('old-binary.dat', Buffer.from([1, 0, 2]))
  git('add', '.')
  git('commit', '-qm', 'binary baseline')
  const before = await take()
  await write('old-large.txt', 'small\n')
  await unlink(join(tree.path, 'old-binary.dat'))
  const external = join(base, 'other')
  await mkdir(external)
  const secret = join(external, 'private.txt')
  await writeFile(secret, 'never read this\n')
  await symlink(
    external,
    join(tree.path, 'directory'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await link(secret, join(tree.path, 'linked.txt'))
  await write('binary.dat', Buffer.from([0, 90, 0]))
  await write('bytes.txt', Buffer.from([255, 254]))
  await write('large.txt', 'a'.repeat(256 * 1024 + 1))
  await write('truncated.txt', '中文'.repeat(8000))
  const set = await compare(before, await take())
  const file = (name: string) => set.files.find((f) => f.path === name)!
  assert.ok(!/never read this|private\.txt/.test(JSON.stringify(set)))
  assert.match(file('linked.txt').note!, /链接/)
  assert.match(file('binary.dat').note!, /二进制/)
  assert.match(file('bytes.txt').note!, /UTF-8/)
  assert.match(file('large.txt').note!, /256 KiB/)
  assert.match(file('old-large.txt').note!, /256 KiB/)
  assert.match(file('old-binary.dat').note!, /二进制/)
  assert.match(file('truncated.txt').note!, /截断/)
  assert.match(file('truncated.txt').diff!, /\+中文/)
  await mkdir(join(tree.path, 'nested'))
  await assert.rejects(capture({ ...tree, path: join(tree.path, 'nested') }), /根目录/)
})

test('an unborn branch and large change sets stay within the node budget', async (t) => {
  const { write, take, git } = await repository(t)
  const before = await take()
  for (let i = 0; i < 100; i++) await write('file-' + i, '"'.repeat(14000) + '\n')
  git('add', '.')
  const set = await compare(before, await take())
  assert.match(set.warning!, /100 项/)
  assert.equal(set.files.length, 80)
  assert.ok(set.files.every((f) => f.status === 'A' && (f.diff || f.note)))
  assert.ok(Buffer.byteLength(JSON.stringify(set)) <= 48 * 1024)
})
