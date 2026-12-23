import test from 'node:test'
import assert from 'node:assert/strict'
import type { Execution, Run } from '../../src/protocol'
import { statistics } from '../../src/statistics'
import { templates } from '../../src/templates'

function run(data: Partial<Run> = {}): Run {
  return {
    id: 'run',
    revision: 1,
    flow: templates()[0],
    tree: { id: 'local', name: 'main', branch: 'main', project: 'project', path: '/private/example' },
    requirement: 'private requirement',
    baseline: { head: 'abc', branch: 'main', changes: ['private.ts'], total: 1, fingerprint: 'old' },
    status: 'completed',
    createdAt: 1000,
    finishedAt: 2000,
    current: 'end',
    steps: [],
    feedback: 'private feedback',
    events: [],
    reworks: {},
    bindings: { agent: 'private-session' },
    ...data,
  }
}

function step(nodeId: string, ms: number, fields: Partial<Execution> = {}): Execution {
  return {
    nodeId,
    startedAt: 1000,
    finishedAt: 1000 + ms,
    status: 'success',
    turns: [{ input: 'private prompt' }],
    output: 'private response',
    attempt: 1,
    ...fields,
  }
}

test('task status buckets are disjoint and elapsed time only includes valid terminal snapshots', () => {
  const history = [
    run(),
    run({ status: 'stopped', finishedAt: 5000 }),
    run({ status: 'completed', finishedAt: 900 }),
    run({ status: 'completed', finishedAt: undefined }),
    run({ status: 'failed', blocked: 'private error' }),
    run({ status: 'waiting' }),
    run({ status: 'running', blocked: 'permission' }),
    run({ status: 'paused' }),
    run({ status: 'pausing' }),
    run({ status: 'stopping' }),
    run({ status: 'running' }),
  ]
  const result = statistics(history)
  assert.equal(result.total, history.length)
  assert.deepEqual(result.states, {
    completed: 3,
    stopped: 1,
    failed: 1,
    waiting: 2,
    paused: 1,
    running: 3,
  })
  assert.deepEqual(result.timing, { count: 2, totalMs: 5000, medianMs: 2500, maxMs: 4000 })
  assert.equal(statistics([...history, run({ finishedAt: 2500 })]).timing.medianMs, 1500)
  assert.deepEqual(statistics([]).timing, { count: 0, totalMs: 0, medianMs: 0, maxMs: 0 })
})

test('time and decisions skip inherited steps, cancelled attempts and missing timestamps', () => {
  const prefix = [
    step('start', 40),
    step('agent', 100),
    step('review', 120, { exit: 'rework', status: 'rework' }),
  ]
  const result = statistics([
    run({ steps: prefix, status: 'stopped' }),
    run({
      flow: templates()[1],
      inherited: { id: 'run', count: prefix.length },
      reworks: { review: 1 },
      steps: [
        ...prefix,
        step('agent', 100, { attempt: 2 }),
        step('review', 200, { exit: 'rework', manualDecision: true }),
        step('approval', 5, { exit: 'reject', manualDecision: true }),
        step('agent', 900, { status: 'cancelled' }),
        step('review', -5),
        step('end', 15),
      ],
    }),
    run({ status: 'running', steps: [step('agent', 0, { status: 'running', finishedAt: undefined })] }),
  ])
  assert.equal(result.reworks, 1)
  assert.equal(result.rejected, 2)
  assert.equal(result.nodeMs, 525)
  assert.deepEqual(
    result.nodes.map((n) => [n.kind, n.count, n.totalMs]),
    [
      ['review', 2, 320],
      ['agent', 2, 200],
      ['approval', 1, 5],
    ],
  )
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('flow filter uses stable ids, latest snapshot names and separate same-kind nodes', () => {
  const flow = templates()[0]
  flow.version = 2
  flow.name = '更名流程'
  flow.nodes[1].name = '提交前检查'
  flow.nodes.push({ ...flow.nodes[1], id: 'other', name: '拟定方案' })
  const history = [
    run({ createdAt: 5000, finishedAt: 6000, flow, steps: [step('agent', 300), step('other', 500)] }),
    run({ steps: [step('agent', 300)] }),
    run({ flow: templates()[2], steps: [step('review', 900)] }),
  ]
  const filtered = statistics(history, flow.id)
  assert.equal(filtered.total, 2)
  assert.equal(filtered.flowCount, 2)
  assert.deepEqual(filtered.flows[0], { id: flow.id, name: '更名流程', count: 2 })
  assert.deepEqual(filtered.nodes, [
    { kind: 'agent', name: '提交前检查', count: 2, totalMs: 600 },
    { kind: 'agent', name: '拟定方案', count: 1, totalMs: 500 },
  ])
  assert.equal(statistics(history).nodes[0].name, 'Codex 开发')
  assert.equal(statistics(history, 'deleted').total, 0)
  assert.equal(statistics(history, 'deleted').flows.length, 2)
})

test('large histories keep the selected flow and full totals in a bounded response', () => {
  const history = Array.from({ length: 500 }, (_, i) => {
    const flow = templates()[0]
    flow.id = 'flow' + i
    flow.name = '超'.repeat(64)
    return run({ flow, createdAt: i, steps: [step('agent', 10)] })
  })
  const all = statistics(history)
  assert.equal(all.flowCount, 500)
  assert.equal(all.total, 500)
  assert.equal(all.nodeMs, 5000)
  assert.ok(all.flows.length < 500)
  assert.ok(Buffer.byteLength(JSON.stringify(all)) < 250_000)
  assert.ok(statistics(history, 'flow0').flows.some((f) => f.id === 'flow0'))
})

test('expanded workflows count child work and concurrent review once, without synthetic boundaries', () => {
  const runs = ['依赖 / 审查', '部署 / 审查'].map((name) => {
    const flow = templates()[2]
    flow.nodes[1].name = name
    flow.nodes.push({
      kind: 'subflow',
      id: 'enter',
      name: '进入',
      flowId: 'child',
      boundary: 'enter',
      x: 0,
      y: 0,
    })
    const reviewers = ['主审', '安全'].map((name) => ({
      name,
      startedAt: 1000,
      finishedAt: 1890,
      turns: [],
      output: 'private',
    }))
    return run({ flow, steps: [step('enter', 20), step('review', 900, { reviewers })] })
  })
  const overall = statistics(runs)
  assert.equal(overall.nodeMs, 1800)
  assert.equal(overall.nodeCount, 1)
  assert.equal(overall.nodes[0].count, 2)
  assert.equal(statistics(runs, runs[0].flow.id).nodeCount, 2)
})
