import { strict as assert } from 'node:assert'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { newNode, type Workflow } from '../../src/flow'
import { compileFlow } from '../../src/subflows'
import type { Chat } from '../../src/worker/cli'
import { host, start, state } from '../host'

const chat: Chat = {
  launch: async () => {
    throw Error('不应启动真实会话')
  },
  send: async () => {
    throw Error('不应发送')
  },
  checkBinding: async () => {},
  poll: async () => ({ done: false }),
}
function fixture(lifetime?: AbortSignal) {
  let calls = 0
  const baseline = { ...state, changes: [], total: 0 }
  const runs = new Map()
  const tools = {
    lifetime,
    command: async () => {
      calls++
      return { code: 0, output: 'ok', timedOut: false, truncated: false, aborted: false }
    },
    readBaseline: async () => ({ ...baseline }),
  }
  const open = () => host(chat, undefined, runs, tools)
  const call = open()
  const flow: Workflow = {
    id: 'test',
    name: '测试',
    version: 0,
    description: '',
    nodes: [newNode('start', 0, 0, 's'), newNode('test', 0, 150, 't'), newNode('end', 0, 300, 'e')],
    edges: [
      { source: 's', port: 'next', target: 't' },
      { source: 't', port: 'next', target: 'e' },
    ],
  }
  Object.assign(flow.nodes[1], { command: 'test' })
  const params = {
    ...start,
    flowId: 'test',
    authorized: true,
    commandsConfirmed: true,
    spec: { kind: 'head' as const, clean: true },
  }
  return { call, open, flow, params, baseline, tools, count: () => calls }
}

test('trigger creation and execution share launch guards, restore the cursor, and feed statistics', async () => {
  const f = fixture()
  await f.call('save', f.flow)
  const p = f.params
  await assert.rejects(f.call('createTrigger', { ...p, authorized: false }), /授权/)
  await assert.rejects(f.call('createTrigger', { ...p, commandsConfirmed: false }), /命令/)
  await assert.rejects(f.call('createTrigger', { ...p, fingerprint: 'stale' }), /基线/)
  const row = await f.call('createTrigger', p)
  assert.equal(f.count(), 0)
  f.baseline.head = 'new'
  f.baseline.fingerprint = 'new-snapshot'
  const restored = f.open()
  await Promise.all([restored.tick(), restored.tick()])
  await setImmediate()
  assert.equal(f.count(), 1)
  const [latest] = await restored('triggers')
  assert.equal(latest.id, row.id)
  assert.equal(latest.last?.state, 'started')
  const run = await restored('run', { id: latest.last!.runId! })
  assert.equal(run.status, 'completed')
  assert.match(run.events[0].message, /触发器/)
  const stats = await restored('statistics', { flowId: 'test' })
  assert.equal(stats.states.completed, 1)
  assert.equal(stats.nodes[0].kind, 'test')
  await f.open().tick()
  assert.equal(f.count(), 1)
})
test('saved authorization does not carry across a changed child or a changed workspace', async () => {
  for (const change of ['child', 'branch', 'dirty'] as const) {
    const f = fixture()
    const child = await f.call('save', f.flow)
    const parent = await f.call('save', {
      ...f.flow,
      id: 'parent',
      nodes: [
        f.flow.nodes[0],
        { ...newNode('subflow', 0, 150, 't'), kind: 'subflow', flowId: child.id },
        f.flow.nodes[2],
      ],
    })
    const request = {
      ...f.params,
      flowId: parent.id,
      dependencies: compileFlow(parent, [child]).dependencies,
    }
    await assert.rejects(f.call('createTrigger', { ...request, commandsConfirmed: false }), /命令/)
    await f.call('createTrigger', request)
    f.baseline.head = 'another'
    if (change === 'child') await f.call('save', { ...child, name: 'changed' })
    if (change === 'branch') f.baseline.branch = 'another'
    if (change === 'dirty') f.baseline.total = 2
    await f.call.tick()
    const [row] = await f.call('triggers')
    assert.equal(f.count(), 0)
    assert.equal(row.last?.state, change === 'dirty' ? 'skipped' : 'error')
    assert.equal(row.enabled, change === 'dirty')
    assert.equal((await f.call('library')).runs.length, 0)
  }
})
test('readiness is rechecked after reserving a trigger and before starting any command', async () => {
  const f = fixture()
  await f.call('save', f.flow)
  await f.call('createTrigger', f.params)
  f.baseline.head = 'changed'
  const manual = await f.call('start', f.params)
  await setImmediate()
  assert.equal((await f.call('run', { id: manual.id })).status, 'completed')
  assert.equal(f.count(), 1)
  await f.call('start', { ...start, flowId: 'audit' })
  await setImmediate()
  await f.call.tick()
  const [row] = await f.call('triggers')
  assert.equal(row.last?.state, 'error')
  assert.match(row.last!.message, /正在执行/)
  assert.equal(f.count(), 1)
})
test('deactivation during the final Git check prevents a late automatic launch', async () => {
  const controller = new AbortController()
  const f = fixture(controller.signal)
  await f.call('save', f.flow)
  await f.call('createTrigger', f.params)
  f.baseline.head = 'changed'
  let checks = 0
  f.tools.readBaseline = async () => {
    if (++checks === 2) controller.abort()
    return { ...f.baseline }
  }
  const resumed = f.open()
  await resumed.tick()
  assert.equal(checks, 2)
  assert.equal(f.count(), 0)
  assert.equal((await resumed('library')).runs.length, 0)
  await resumed.tick()
  assert.equal(checks, 2)
})
