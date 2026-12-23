import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { deflateRawSync } from 'node:zlib'
import {
  blankFlow,
  defaultRule,
  newNode,
  validate,
  workflowSchema,
  isCommand,
  type Workflow,
} from '../../src/flow'
import { createRun, Engine, fromCheckpoint } from '../../src/worker/engine'
import { templates } from '../../src/templates'
import type { Chat, Poll } from '../../src/worker/cli'
import type { Run } from '../../src/protocol'
import { host, start, state } from '../host'

const chat: Chat = {
  launch: async () => crypto.randomUUID(),
  checkBinding: async () => {},
  send: async () => crypto.randomUUID(),
  poll: async () => ({ done: true, output: '{"verdict":"pass","summary":"ok","issues":[]}' }),
}
const tree = { id: 'tree', name: 'main', branch: 'main', project: 'Demo', path: '/demo' }
const complete = (code: number | null, output = '') => ({
  code,
  output,
  timedOut: false,
  aborted: false,
  truncated: false,
})
const launch = { ...start, flowId: 'tests', commandsConfirmed: true }
const read = async (call: ReturnType<typeof host>, id: string) => {
  await setImmediate()
  return call('run', { id })
}

function branchFlow(): Workflow {
  const command = newNode('test', 0, 140, 'checks')
  const condition = newNode('condition', 0, 280, 'decide')
  if (!isCommand(command) || condition.kind !== 'condition') throw Error()
  command.command = 'npm test'
  command.onFailure = 'branch'
  condition.rules = [{ ...defaultRule(), field: 'exitCode', op: 'eq', value: '0' }]
  return {
    id: 'tests',
    name: '测试',
    description: '',
    version: 0,
    nodes: [
      newNode('start', 0, 0, 'start'),
      command,
      condition,
      newNode('approval', 280, 420, 'manual'),
      newNode('end', 0, 540, 'end'),
    ],
    edges: [
      { source: 'start', target: 'checks', port: 'next' },
      { source: 'checks', target: 'decide', port: 'next' },
      { source: 'decide', target: 'end', port: 'yes' },
      { source: 'decide', target: 'manual', port: 'no' },
      { source: 'manual', target: 'end', port: 'approve' },
    ],
  }
}

test('both condition outlets are required and validated for cycles and mandatory upstream results', () => {
  const flow = branchFlow()
  assert.deepEqual(validate(workflowSchema.parse(flow)), [])
  flow.edges[3].target = 'checks'
  assert.match(validate(flow).join(), /无限循环/)
  flow.edges.splice(3, 1)
  assert.match(validate(flow).join(), /否则/)
  flow.edges.push({ source: 'decide', target: 'manual', port: 'no' })
  const condition = flow.nodes[2]
  assert.ok(condition.kind === 'condition')
  condition.rules[0].source = 'manual'
  assert.match(validate(flow).join(), /必经/)
  condition.rules[0].source = 'start'
  assert.match(validate(flow).join(), /退出码/)
  condition.rules[0].source = 'checks'
  condition.rules[0].op = 'gt'
  condition.rules[0].value = 'NaN'
  assert.match(validate(flow).join(), /数值/)
  const cmd = flow.nodes[1]
  assert.ok(isCommand(cmd))
  cmd.command = 'npm test\necho bad'
  assert.match(validate(flow).join(), /单行/)
  assert.throws(() => workflowSchema.parse({ ...flow, nodes: [{ ...cmd, timeout: 0 }] }))
})

test('a command needs confirmation, uses literal text, and routes nonzero exit to a human with immutable step Diff', async () => {
  const flow = branchFlow()
  const node = flow.nodes[1]
  assert.ok(isCommand(node))
  node.command = 'echo {{input.requirement}}'
  const storage = new Map()
  const commands: string[] = []
  const call = host(chat, undefined, storage, {
    command: async (tree, node) => {
      commands.push(tree.path + ':' + node.command)
      return complete(7, 'failure')
    },
    track: async () => async () => ({
      files: [{ path: 'a', status: 'M', before: ' M', after: ' M', diff: '-one\n+two' }],
    }),
  })
  await call('save', flow)
  await assert.rejects(call('start', { ...launch, commandsConfirmed: false }), /确认/)
  assert.deepEqual(commands, [])
  const { id } = await call('start', launch)
  const run = await read(call, id)
  assert.equal(run.status, 'waiting')
  assert.equal(run.current, 'manual')
  assert.equal(run.steps[2].exit, 'no')
  assert.equal(run.steps[1].command?.code, 7)
  assert.equal(run.steps[3].output, 'failure')
  assert.deepEqual(commands, ['/demo:echo {{input.requirement}}'])
  const restored = host(chat, undefined, storage)
  assert.equal((await restored('run', { id })).steps[1].changes?.files[0].diff, '-one\n+two')
  await restored('control', { id, revision: run.revision, action: 'approve' })
  assert.equal((await read(restored, id)).status, 'completed')
})

test('condition AND/OR, upstream JSON, invalid and truncated fields never silently take the false branch', async () => {
  const flow = branchFlow()
  const n = flow.nodes[2]
  assert.ok(n.kind === 'condition')
  n.rules.push({
    ...defaultRule(),
    source: 'checks',
    field: 'json',
    path: 'stats.0.failed',
    op: 'lte',
    value: '1',
  })
  const perform = async (output: string, truncated = false) => {
    const call = host(chat, undefined, undefined, {
      command: async () => ({ ...complete(0, output), truncated }),
    })
    await call('save', flow)
    return read(call, (await call('start', launch)).id)
  }
  assert.equal((await perform('{"stats":[{"failed":1}]}')).status, 'completed')
  assert.equal((await perform('{"stats":[{"failed":3}]}')).status, 'waiting')
  assert.match((await perform('not json')).error!, /JSON/)
  assert.match((await perform('{"stats":[{}]}')).error!, /找不到/)
  assert.match((await perform('{"stats":[{"failed":true}]}')).error!, /非数值/)
  assert.match((await perform('{}', true)).error!, /截断/)
  n.mode = 'any'
  assert.equal((await perform('{"stats":[{"failed":3}]}')).status, 'completed')
})

test('failed commands stop by default, explicit retry preserves attempts, timeouts never take a branch', async () => {
  const flow = branchFlow()
  const cmd = flow.nodes[1]
  assert.ok(isCommand(cmd))
  cmd.onFailure = 'stop'
  let count = 0
  const call = host(chat, undefined, undefined, {
    command: async () => complete(count++ === 0 ? 2 : 0, 'log' + count),
    track: async () => {
      throw Error('unavailable')
    },
  })
  await call('save', flow)
  const { id } = await call('start', launch)
  const run = await read(call, id)
  assert.equal(run.status, 'failed')
  assert.match(run.error!, /退出码 2/)
  assert.equal(run.steps.at(-1)?.output, 'log1')
  assert.match(run.steps.at(-1)?.changes?.warning!, /Git/)
  await call('control', { id, revision: run.revision, action: 'retry' })
  const retried = await read(call, id)
  assert.equal(retried.status, 'completed')
  assert.deepEqual(
    retried.steps.filter((s) => s.nodeId === 'checks').map((s) => [s.status, s.attempt]),
    [
      ['failed', 1],
      ['success', 2],
    ],
  )
  const timed = host(chat, undefined, undefined, {
    command: async () => ({ ...complete(null), timedOut: true }),
  })
  await timed('save', branchFlow())
  assert.match((await read(timed, (await timed('start', launch)).id)).error!, /超时/)
})

test('a second condition never treats forwarded truncated text or a command that prints JSON as a review', async () => {
  const flow = branchFlow()
  const second = newNode('condition', 280, 600, 'second')
  assert.ok(second.kind === 'condition')
  flow.nodes.push(second)
  flow.edges[2].target = second.id
  flow.edges.push(
    { source: second.id, port: 'yes', target: 'end' },
    { source: second.id, port: 'no', target: 'manual' },
  )
  second.rules = [{ ...defaultRule(), field: 'verdict', op: 'eq', value: 'pass' }]
  assert.match(validate(flow).join(), /审查字段/)
  second.rules = [{ ...defaultRule(), field: 'output', op: 'excludes', value: 'failure' }]
  const call = host(chat, undefined, undefined, {
    command: async () => ({ ...complete(0, 'clipped'), truncated: true }),
  })
  await call('save', flow)
  const result = await read(call, (await call('start', launch)).id)
  assert.equal(result.current, 'second')
  assert.match(result.error!, /截断/)
})

test('stop aborts a running command, does not schedule a successor and interrupted commands never auto-run', async () => {
  const storage = new Map()
  let calls = 0
  const command = async (_tree: typeof tree, _node: unknown, signal: AbortSignal) => {
    calls++
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    return { ...complete(null), aborted: true }
  }
  const call = host(chat, undefined, storage, { command })
  await call('save', branchFlow())
  const { id } = await call('start', launch)
  const run = await read(call, id)
  const rebooted = host(chat, undefined, structuredClone(storage), { command })
  const interrupted = await rebooted('run', { id })
  assert.equal(interrupted.status, 'failed')
  assert.match(interrupted.error!, /没有自动重跑/)
  assert.equal(calls, 1)
  await call('control', { id, revision: run.revision, action: 'stop' })
  const stopped = await read(call, id)
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.steps.length, 2)
  assert.equal(stopped.steps[1].command?.aborted, true)
})

test('per-node model and Skill configuration is applied on initial development, review, and original-session rework', async () => {
  const flow = templates()[0]
  Object.assign(flow.nodes[1], { model: 'dev', effort: 'high', skills: ['tdd'] })
  Object.assign(flow.nodes[2], { model: 'review', effort: 'low', skills: ['code-review'] })
  const settings: unknown[] = [],
    inputs: string[] = []
  const replies = [
    'one',
    JSON.stringify({
      verdict: 'changes_requested',
      summary: 'bad',
      issues: [{ severity: 'P1', file: 'x', line: 1, description: 'x', suggestion: 'y' }],
    }),
    'two',
    '{"verdict":"pass","summary":"ok","issues":[]}',
  ]
  const call = host({
    ...chat,
    launch: async (_, options) => {
      settings.push(options)
      return 's' + settings.length
    },
    send: async (_, input) => {
      inputs.push(input)
      return 'r' + inputs.length
    },
    poll: async () => ({ done: true, output: replies.shift()! }),
  })
  const saved = await call('save', flow)
  const run = await read(call, (await call('start', { ...start, version: saved.version })).id)
  assert.equal(run.status, 'completed')
  assert.deepEqual(settings, [
    { model: 'dev', effort: 'high' },
    { model: 'review', effort: 'low' },
  ])
  assert.deepEqual(
    inputs.map((s) => s.match(/\$[\w-]+/)?.[0]),
    ['$tdd', '$code-review', '$tdd', '$code-review'],
  )
  assert.deepEqual(
    run.steps.filter((s) => s.sessionId).map((s) => s.sessionId),
    ['s1', 's2', 's1', 's2'],
  )
  Object.assign(flow.nodes[1], { session: 'from' })
  assert.match(validate(flow).join(), /沿用/)
})

test('legacy path-keyed safe boundary restores paused and a missing send receipt requires manual action', async () => {
  const original = createRun(templates()[0], tree, state, 'legacy')
  const snapshots: Run[] = []
  const driver = new Engine(original, { ...chat, send: () => new Promise(() => {}) }, async (snap) => {
    snapshots.push(snap)
  })
  await driver.start()
  await setImmediate()
  let sent = 0
  for (const snap of [snapshots[2], snapshots.at(-1)!]) {
    const storage = new Map<string, unknown>([
      ['run.oldpathhash', deflateRawSync(JSON.stringify(snap)).toString('base64')],
    ])
    const call = host({ ...chat, send: async () => String(++sent) }, undefined, storage)
    const restored = await call('run', { id: snap.id })
    if (snap.steps.length === 1) {
      assert.equal(restored.status, 'paused')
      await call('control', { id: snap.id, revision: restored.revision, action: 'resume' })
      assert.equal((await read(call, snap.id)).status, 'completed')
      assert.equal(sent, 2)
      assert.deepEqual([...storage.keys()], ['run.oldpathhash'])
    } else {
      assert.equal(restored.status, 'failed')
      assert.match(restored.error!, /缺少请求回执/)
      assert.equal(sent, 2)
    }
  }
})

test('two pending worktrees update the status bar, notifications are deduplicated and can be muted across restart', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events: { key: string; input: unknown }[] = []
  const storage = new Map()
  const gate = Promise.withResolvers<Poll>()
  const observed = (key: string, input: unknown) => events.push({ key, input })
  const notices = () => events.filter((e) => e.key === 'notifications.show')
  const pending = () => events.filter((e) => e.key === 'statusBar.update').at(-1)?.input
  let polls = 0
  const call = host(
    { ...chat, poll: async () => (++polls <= 2 ? { done: false, blocked: '等待授权' } : gate.promise) },
    undefined,
    storage,
    {},
    observed,
  )
  const { id } = await call('start', start)
  await read(call, id)
  await call('start', { ...start, treeId: 'other' })
  await setImmediate()
  t.mock.timers.tick(300)
  assert.equal(notices().length, 1)
  assert.match(JSON.stringify(pending()), /1 待处理/)
  assert.equal((await call('library')).runs.length, 2)
  assert.equal(JSON.stringify(notices()).includes(start.requirement), false)
  gate.resolve({ done: true, output: 'bad report' })
  await setImmediate()
  assert.match(JSON.stringify(pending()), /2 待处理/)
  t.mock.timers.tick(300)
  assert.equal(notices().length, 2)
  assert.match(JSON.stringify(notices().at(-1)), /审查转人工 2/)
  await call('notifications', { enabled: false })
  const restored = host(chat, undefined, storage, {}, observed)
  assert.equal((await restored('library')).notifications, false)
  const run = await restored('run', { id })
  await restored('control', { id, revision: run.revision, action: 'approve' })
  await setImmediate()
  assert.match(JSON.stringify(pending()), /1 待处理/)
  t.mock.timers.tick(300)
  assert.equal(notices().length, 2)
})

test('corrupt history cannot hide another pending request or silently bypass its worktree lock', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const storage = new Map<string, unknown>()
  const call = host({ ...chat, poll: () => new Promise(() => {}) }, undefined, storage)
  const { id } = await call('start', start)
  await read(call, id)
  storage.set('run.corrupt', 'bad')
  storage.set('run.invalid', deflateRawSync('{}').toString('base64'))
  const events: string[] = []
  let polled = false
  const restored = host(
    {
      ...chat,
      poll: async () => {
        if (polled) return new Promise(() => {})
        polled = true
        return { done: false, blocked: '等待授权' }
      },
    },
    undefined,
    storage,
    {},
    (key) => events.push(key),
  )
  assert.equal((await restored('library')).unreadable, 2)
  const active = await read(restored, id)
  assert.equal(active.status, 'pausing')
  assert.equal(active.blocked, '等待授权')
  t.mock.timers.tick(300)
  assert.equal(events.filter((e) => e === 'notifications.show').length, 1)
  await assert.rejects(restored('start', start), /记录无法恢复/)
  await assert.rejects(restored('start', { ...start, checkedInterrupted: true }), /正在执行/)
  assert.equal(storage.get('run.corrupt'), 'bad')
})

test('stopping at a restored end checkpoint never marks the flow complete', async () => {
  const snapshots: Run[] = []
  const flow = blankFlow()
  flow.edges.push({ source: 'start', target: 'end', port: 'next' })
  const run = createRun(flow, tree, state, 'checkpoint')
  await new Engine(run, chat, async (snap) => {
    snapshots.push(snap)
  }).start()
  await setImmediate()
  const snap = snapshots.find((s) => s.steps.at(-1)?.nodeId === 'end' && s.status === 'running')!
  const engine = new Engine(snap, chat, async () => {})
  await engine.recover()
  assert.equal(snap.status, 'paused')
  await engine.control({ id: snap.id, revision: snap.revision, action: 'stop' })
  await setImmediate()
  assert.equal(snap.status, 'stopped')
  assert.equal(snap.steps.at(-1)?.status, 'cancelled')
})

test('a failed approval checkpoint is retried as a gate, not a running node', async () => {
  const run = createRun(templates()[1], tree, state, 'approve')
  let failed = false,
    writes = 0
  const driver = new Engine(run, chat, async (snapshot) => {
    if (++writes > 40) throw Error('loop')
    if (snapshot.status === 'waiting' && !failed) {
      failed = true
      throw Error('storage unavailable')
    }
  })
  await driver.start()
  await setImmediate()
  assert.equal(run.status, 'failed')
  const previous = writes
  await driver.control({ id: run.id, revision: run.revision, action: 'retry' })
  await setImmediate()
  assert.equal(run.status, 'waiting')
  assert.equal(writes, previous + 1)
  await driver.control({ id: run.id, revision: run.revision, action: 'approve' })
  await setImmediate()
  assert.equal(run.status, 'completed')
})

test('failed stop write retains the path lock and restoring two legacy owners permits only conflict resolution', async () => {
  const storage = new Map<string, unknown>()
  const call = host(
    { ...chat, poll: async () => ({ done: true, output: 'needs approval' }) },
    undefined,
    storage,
  )
  const { id } = await call('start', start)
  const pending = await read(call, id)
  assert.equal(pending.status, 'waiting')
  const earlier = structuredClone(storage)
  const original = storage.set.bind(storage)
  storage.set = () => {
    storage.set = original
    throw Error('rate_limited')
  }
  await assert.rejects(
    call('control', { id, action: 'stop', revision: pending.revision }),
    /rate_limited/,
  )
  const blocked = await read(call, id)
  assert.equal(blocked.status, 'failed')
  assert.ok(blocked.stopRequested)
  await assert.rejects(call('start', start), /正在执行/)
  await call('control', { id, action: 'release', revision: blocked.revision })
  await call('start', start)

  const duplicate = { ...pending, id: 'duplicate' }
  earlier.set('run.duplicate', deflateRawSync(JSON.stringify(duplicate)).toString('base64'))
  const restored = host(chat, undefined, earlier)
  await assert.rejects(
    restored('control', { id, action: 'approve', revision: pending.revision }),
    /冲突任务/,
  )
  await restored('control', { id: duplicate.id, action: 'stop', revision: duplicate.revision })
  await restored('control', { id, action: 'approve', revision: pending.revision })
  assert.equal((await read(restored, id)).status, 'completed')
})

test('one recovery write failure does not break the library or lose a receipt', async () => {
  const storage = new Map<string, unknown>()
  const call = host({ ...chat, poll: () => new Promise(() => {}) }, undefined, storage)
  const { id } = await call('start', start)
  const run = await read(call, id)
  const original = storage.set.bind(storage)
  storage.set = () => {
    storage.set = original
    throw Error('rate_limited')
  }
  const restored = host({ ...chat, send: async () => assert.fail('duplicate send') }, undefined, storage)
  const failed = await restored('run', { id })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.steps.at(-1)?.turns[0].requestId, run.steps.at(-1)?.turns[0].requestId)
  await restored('control', { id, action: 'retry', revision: failed.revision })
  assert.equal((await read(restored, id)).status, 'paused')
})

test('historical continuation preserves prefix outputs, uses an immutable flow and new sessions, and obeys locks', async () => {
  const inputs: string[] = []
  const call = host({
    ...chat,
    send: async (_, input) => {
      inputs.push(input)
      return crypto.randomUUID()
    },
  })
  const { id } = await call('start', start)
  const original = await read(call, id)
  assert.equal(original.status, 'completed')
  const checkpoint = { id, revision: original.revision, index: 2 }
  await call('remove', { id: start.flowId, version: 1 })
  await assert.rejects(call('start', { ...start, treeId: 'other', checkpoint }), /Worktree/)
  await assert.rejects(call('start', { ...start, checkpoint: { ...checkpoint, index: 33 } }), /完整/)
  const resumed = await call('start', { ...start, checkpoint })
  const run = await read(call, resumed.id)
  assert.equal(inputs.length, 3)
  assert.match(inputs.at(-1)!, /独立审查/)
  assert.equal(run.status, 'completed')
  assert.deepEqual(run.steps.slice(0, 2), original.steps.slice(0, 2))
  assert.notEqual(run.bindings.review, original.bindings.review)
  assert.equal(run.bindings.agent, undefined)
  assert.deepEqual(await call('run', { id }), original)
  assert.equal((await call('library')).runs.length, 2)
})

test('checkpoint rechecks command approval, never replays preceding commands and rejects unavailable shared sessions', async () => {
  let calls = 0
  const call = host(chat, undefined, undefined, {
    command: async () => {
      calls++
      return complete(0, 'ok')
    },
  })
  await call('save', branchFlow())
  const first = await read(call, (await call('start', launch)).id)
  const checkpoint = { id: first.id, revision: first.revision, index: 2 }
  await assert.rejects(call('start', { ...launch, commandsConfirmed: false, checkpoint }), /确认/)
  const second = await read(call, (await call('start', { ...launch, checkpoint })).id)
  assert.equal(calls, 1)
  assert.equal(second.status, 'completed')
  assert.deepEqual(second.inherited, { id: first.id, count: 2 })
  const flow = templates()[0]
  flow.nodes.push(newNode('agent', 250, 200, 'analysis'))
  flow.edges[0].target = 'analysis'
  flow.edges.push({ source: 'analysis', target: 'agent', port: 'next' })
  Object.assign(flow.nodes[1], { session: 'from', from: 'analysis' })
  const original = createRun(flow, tree, state, 'needs analysis')
  const engine = new Engine(original, chat, async () => {})
  await engine.start()
  await setImmediate()
  assert.equal(original.status, 'completed')
  assert.throws(() => fromCheckpoint(original, 2, tree, state), /依赖前置会话/)
  assert.equal(fromCheckpoint(original, 1, tree, state).current, 'analysis')
})

test('review limited to changed files includes observed paths and diverts incomplete scope to a human without sending', async () => {
  const flow = templates()[1]
  Object.assign(flow.nodes[2], { scope: 'changed' })
  flow.edges.push({ source: 'review', target: 'approval', port: 'manual' })
  const inputs: string[] = []
  const run = async (partial: boolean) => {
    const call = host(
      {
        ...chat,
        send: async (_, input) => {
          inputs.push(input)
          return crypto.randomUUID()
        },
      },
      undefined,
      undefined,
      {
        track: async () => async () => ({
          files: [{ path: 'changed.txt', before: '', after: ' M', status: 'M' }],
          ...(partial ? { warning: 'partial' } : {}),
        }),
      },
    )
    await call('save', flow)
    return read(call, (await call('start', { ...start, flowId: flow.id, version: 2 })).id)
  }
  assert.equal((await run(false)).status, 'waiting')
  assert.match(inputs[1], /只审查.*\n\["changed.txt"\]/)
  const partial = await run(true)
  assert.equal(partial.current, 'approval')
  assert.equal(partial.status, 'waiting')
  assert.match(partial.steps.at(-1)!.output, /未发送审查/)
  assert.equal(inputs.length, 3)
})
