import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, OrcaChat } from '../../src/worker/cli'

const tree = { id: 'tree', name: 'main', project: 'test', path: '/project', branch: 'main' }
const worktree = {
  ...tree,
  id: 'repo::/project',
  hostId: 'local',
  isBare: false,
  isArchived: false,
  head: 'abc',
}
const receipt = { kind: 'chat', orcaSessionId: 's', requestId: 'r' }
const done = { status: 'done', turn: 'own', outcome: 'success', requestId: 'r', orcaSessionId: 's' }
const input = '你好 " $HOME & --now\n中文'
const user = { kind: 'message', role: 'user', text: input }
const answer = { kind: 'message', role: 'assistant', text: 'response' }
const history = {
  kind: 'chat',
  agent: 'codex',
  state: 'done',
  orcaSessionId: 's',
  entries: [user, answer],
}

test('read local Codex model efforts and Skill names independently, pass model arguments only on launch', async () => {
  const calls: string[][] = []
  const cli = async (args: string[]) => {
    calls.push(args)
    if (args[0] === 'skills')
      return {
        skills: [
          { name: 'tdd', providers: ['codex'], description: 'test first' },
          { name: 'tdd', providers: ['agent-skills'] },
          { name: 'work', providers: ['agent-skills'] },
          { name: 'bad\nname', providers: ['codex'] },
          { name: 'other', providers: ['claude'] },
        ],
      }
    if (args[1] === 'models')
      return { agent: 'codex', models: [{ id: 'm', efforts: [{ value: 'high' }] }] }
    if (args[0] === 'worktree') return { worktree }
    return { worktreeId: worktree.id, outcome: { kind: 'structured', sessionId: 's' } }
  }
  const list = await catalog(cli)
  assert.deepEqual(
    list.skills.map((s) => s.name),
    ['tdd', 'work'],
  )
  assert.deepEqual(list.models, [{ id: 'm', efforts: ['high'] }])
  assert.deepEqual(list.warnings, [])
  const partial = await catalog(async (args) => {
    if (args[0] === 'skills') throw Error('offline')
    return cli(args)
  })
  assert.deepEqual(partial.models, list.models)
  assert.equal(partial.warnings.length, 1)
  const chat = new OrcaChat(cli)
  await assert.rejects(chat.launch(tree, { effort: 'high' }), /模型/)
  await chat.launch(tree, { model: 'm', effort: 'high' })
  assert.deepEqual(calls.at(-1)?.slice(-4), ['--model', 'm', '--effort', 'high'])
})

test('verified worktree, structured chat only, single prompt argument and matched receipt', async () => {
  const calls: string[][] = []
  const data: unknown[] = [
    { worktree },
    { worktreeId: worktree.id, outcome: { kind: 'structured', sessionId: 's' } },
    { status: 'accepted', receipt },
    done,
    history,
  ]
  const chat = new OrcaChat(async (args) => {
    calls.push(args)
    return data.shift()
  })
  const id = await chat.launch(tree)
  const request = await chat.send(id, input)
  assert.deepEqual(await chat.poll(id, request, input), { done: true, output: 'response' })
  assert.deepEqual(calls[1], [
    'agent',
    'launch',
    '--agent',
    'codex',
    '--surface',
    'chat',
    '--worktree',
    'id:repo::/project',
  ])
  assert.deepEqual(calls[2], ['agent', 'send', 'orca_session_id:s', input])
  assert.deepEqual(calls[3].slice(0, 3), ['agent', 'wait', 'r'])
})
test('refuse terminal fallback, wrong path, remote and archived workspaces', async () => {
  for (const diff of [
    { path: '/another' },
    { hostId: 'ssh:host' },
    { isArchived: true },
    { branch: 'another' },
  ]) {
    let calls = 0
    const chat = new OrcaChat(async () => {
      calls++
      return { worktree: { ...worktree, ...diff } }
    })
    await assert.rejects(chat.launch(tree))
    assert.equal(calls, 1)
  }
  const chat = new OrcaChat(async (args) =>
    args[0] === 'worktree' ? { worktree } : { worktreeId: worktree.id, outcome: { kind: 'terminal' } },
  )
  await assert.rejects(chat.launch(tree), /Chat/)
})
test('permission polling distinguishes timeout from refusal and shared turns', async () => {
  const chat = new OrcaChat(async () => ({ ...done, status: 'timed_out', blockedOn: 'permission' }))
  assert.deepEqual(await chat.poll('s', 'r', input), { done: false, blocked: '等待 Orca 会话授权' })
  for (const diff of [
    { status: 'unproven' },
    { status: 'fenced' },
    { status: 'refused' },
    { turn: 'shared' },
    { requestId: 'other' },
    { orcaSessionId: 'other' },
    { outcome: 'failure' },
  ]) {
    await assert.rejects(new OrcaChat(async () => ({ ...done, ...diff })).poll('s', 'r', input))
  }
})
test('never take an unrelated, truncated or incomplete answer', async () => {
  for (const diff of [
    { entries: [user, answer, { ...user, text: 'unrelated' }, answer] },
    { entries: [user, { ...answer, shortened: true }] },
    { entries: [answer] },
    { state: 'working' },
    { state: undefined },
    { orcaSessionId: 'other' },
  ]) {
    const chat = new OrcaChat(async (args) => (args[1] === 'wait' ? done : { ...history, ...diff }))
    await assert.rejects(chat.poll('s', 'r', input), /完整回复/)
  }
})
test('recheck session ownership and idle status before reuse', async () => {
  const place = { worktreeId: worktree.id, agent: 'codex', hostId: 'local', state: 'done' }
  const show = (places: unknown[]) =>
    new OrcaChat(async (args) =>
      args[0] === 'worktree' ? { worktree } : { kind: 'chat', orcaSessionId: 's', places },
    ).checkBinding(tree, 's')
  await show([place])
  for (const places of [
    [],
    [place, place],
    [{ ...place, state: 'working' }],
    [{ ...place, worktreeId: 'another' }],
  ]) {
    await assert.rejects(show(places))
  }
})
