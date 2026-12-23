import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { defaultRule, newNode, workflowSchema, type Workflow, type FlowNode } from '../../src/flow'
import { compileFlow, flowProblems } from '../../src/subflows'
import { templates } from '../../src/templates'
import { createRun } from '../../src/worker/engine'
import type { Chat } from '../../src/worker/cli'
import { host, start, state } from '../host'

function chain(id: string, body: FlowNode[]): Workflow {
  const nodes = [newNode('start', 0, 0, 'start'), ...body, newNode('end', 0, 800, 'end')]
  return {
    id,
    name: id,
    version: 0,
    description: '',
    nodes,
    edges: nodes.slice(0, -1).map((n, i) => ({
      source: n.id,
      target: nodes[i + 1].id,
      port: n.kind === 'approval' ? 'approve' : 'next',
    })),
  }
}
const sub = (flowId: string, id = 'call') => ({
  ...newNode('subflow', 0, 0, id),
  kind: 'subflow' as const,
  name: id,
  flowId,
})
const pass = JSON.stringify({ verdict: 'pass', summary: '通过', issues: [] })
function adapter(sent: { session: string; input: string }[] = []): Chat {
  return {
    launch: async () => crypto.randomUUID(),
    checkBinding: async () => {},
    send: async (session, input) => {
      sent.push({ session, input })
      return crypto.randomUUID()
    },
    poll: async (_session, _id, input) => ({
      done: true,
      output: input.includes('独立审查者') ? pass : '结果' + sent.length,
    }),
  }
}

test('nested and repeated calls isolate sessions, node references, approvals and output variables', async () => {
  const sent: { session: string; input: string }[] = []
  const call = host(adapter(sent))
  const first = newNode('agent', 0, 0, 'a')
  const second = newNode('agent', 0, 0, 'b')
  Object.assign(first, { name: '分析', prompt: '子输入 {{previous.output}}' })
  Object.assign(second, {
    name: '修复',
    session: 'from',
    from: 'a',
    prompt: '{{分析.output}} · {{a.output}}',
  })
  const child = await call('save', chain('child', [first, second]))
  const middle = await call('save', chain('middle', [sub('child', 'sf0')]))
  const finish = newNode('approval', 0, 0, 'gate')
  Object.assign(finish, { prompt: '返回值 {{left.output}} / {{right.output}}' })
  const parent = await call(
    'save',
    chain('parent', [sub('middle', 'left'), sub('middle', 'right'), finish]),
  )
  const before = structuredClone([parent, middle, child])
  const { flow, dependencies } = compileFlow(parent, [child, middle])
  assert.deepEqual([parent, middle, child], before)
  assert.equal(new Set(flow.nodes.map((n) => n.id)).size, flow.nodes.length)
  assert.deepEqual(workflowSchema.parse(flow), flow)
  const { id } = await call('start', { ...start, flowId: parent.id, dependencies })
  await setImmediate()
  const run = await call('run', { id })
  assert.equal(run.status, 'waiting')
  assert.equal(sent.length, 4)
  assert.equal(sent[0].session, sent[1].session)
  assert.equal(sent[2].session, sent[3].session)
  assert.notEqual(sent[1].session, sent[2].session)
  assert.ok(sent[0].input.includes('子输入 ' + start.requirement))
  assert.ok(sent[1].input.includes('结果1 · 结果1'))
  assert.ok(sent[2].input.includes('子输入 结果2'))
  assert.ok(sent[3].input.includes('结果3 · 结果3'))
  assert.match(run.steps.at(-1)!.turns[0].input, /返回值 结果2 \/ 结果4/)
})

test('rejects cycles, missing or invalid templates, and oversized expansion before execution', () => {
  const a = chain('a', [sub('b')]),
    b = chain('b', [sub('a')])
  assert.match(flowProblems(a, [a, b])[0], /循环/)
  assert.match(flowProblems(a, [])[0], /不存在/)
  assert.throws(() => compileFlow(a, [{ ...b, edges: [] }]), /不可用/)
  const many = chain(
    'many',
    Array.from({ length: 18 }, (_, i) => sub('quick', 'call' + i)),
  )
  assert.throws(() => compileFlow(many, templates()), /60/)
  const invalid = chain('invalid', [sub('')])
  assert.match(flowProblems(invalid, [invalid])[0], /选择流程/)
})

test('child references cannot bind to parent nodes or bypass expansion', () => {
  const parent = chain('parent', [newNode('agent', 0, 0, 'parentOnly'), sub('child')])
  const node = newNode('agent', 0, 0, 'childAgent')
  Object.assign(node, { prompt: '{{parentOnly.output}}' })
  assert.throws(() => compileFlow(parent, [chain('child', [node])]), /parentOnly\.output/)
  const tree = { id: 'tree', name: 'main', path: '/demo', project: 'demo', branch: 'main' }
  assert.throws(() => createRun(parent, tree, state, 'test'), /展开全部子流程/)
})

test('rechecks dependencies, shows nested commands, and preserves the expanded graph on recovery and restart', async () => {
  let executions = 0
  const tools = {
    command: async () => {
      executions++
      return { code: 0, timedOut: false, truncated: false, aborted: false, output: 'ok' }
    },
  }
  const storage = new Map()
  const call = host(adapter(), undefined, storage, tools)
  const command = newNode('command', 0, 0, 'cmd')
  Object.assign(command, { command: 'test-command' })
  const condition = newNode('condition', 0, 0, 'cond')
  Object.assign(condition, {
    rules: [{ ...defaultRule(), source: 'cmd', field: 'exitCode', op: 'eq', value: '0' }],
  })
  const action = chain('child', [command, condition])
  action.edges[2].port = 'yes'
  action.edges.push({ source: 'cond', target: 'end', port: 'no' })
  const child = await call('save', action)
  const parent = await call('save', chain('parent', [sub('child')]))
  const { flow, dependencies } = compileFlow(parent, [child])
  assert.equal(flow.nodes.filter((n) => n.kind === 'command').length, 1)
  const params = { ...start, flowId: parent.id, dependencies }
  await assert.rejects(call('start', params), /命令/)
  await assert.rejects(call('remove', { id: child.id, version: 1 }), /引用/)
  assert.equal(executions, 0)
  const { id } = await call('start', { ...params, commandsConfirmed: true })
  await setImmediate()
  assert.equal(executions, 1)
  await call('save', { ...child, name: '新子流程' })
  await assert.rejects(call('start', { ...params, commandsConfirmed: true }), /子流程已变化/)
  const restored = host(adapter(), undefined, storage, tools)
  const saved = await restored('run', { id })
  assert.equal(saved.status, 'completed')
  assert.ok(saved.steps.some((s) => s.exit === 'yes'))
  assert.deepEqual(saved.flow, flow)
  const checkpoint = { id, revision: saved.revision, index: 1 }
  const restart = { ...start, flowId: parent.id, checkpoint }
  await assert.rejects(restored('start', restart), /命令/)
  await restored('start', { ...restart, commandsConfirmed: true })
  await setImmediate()
  assert.equal(executions, 2)
})

test('TAPD template verifies the plan before implementation and fans out to isolated reviews', async () => {
  const sent: { session: string; input: string }[] = []
  const store = new Map<string, unknown>([['templates', templates().slice(0, 3)]])
  const call = host(adapter(sent), undefined, store)
  const { flows } = await call('library')
  assert.equal(flows[3].id, 'tapd')
  const { id } = await call('start', { ...start, flowId: 'tapd' })
  await setImmediate()
  const plan = await call('run', { id })
  assert.equal(plan.status, 'waiting')
  assert.equal(sent.length, 1)
  assert.match(sent[0].input, /只读/)
  await call('control', { id, revision: plan.revision, action: 'approve' })
  await setImmediate()
  const acceptance = await call('run', { id })
  assert.equal(acceptance.status, 'waiting')
  assert.equal(sent[0].session, sent[1].session)
  assert.equal(new Set(sent.map((s) => s.session)).size, 3)
  assert.equal(acceptance.steps.at(-2)?.reviewers?.length, 2)
  await call('remove', { id: 'tapd', version: 1 })
  const reopened = host(adapter(), undefined, store)
  assert.equal(
    (await reopened('library')).flows.some((f) => f.id === 'tapd'),
    false,
  )
  assert.equal((await reopened('run', { id })).status, 'waiting')
})
