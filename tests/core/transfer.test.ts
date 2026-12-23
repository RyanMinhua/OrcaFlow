import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { isCommand, newNode, type Workflow } from '../../src/flow'
import { templates } from '../../src/templates'
import { compileFlow } from '../../src/subflows'
import { parseTemplate, exportTemplate, maxFileBytes } from '../../src/transfer'
import { host, start } from '../host'

function example() {
  return readFileSync('examples/test-driven-development.orcaflow', 'utf8')
}
function unexpected(): never {
  throw Error('Import must not execute anything')
}
const chat = { launch: unexpected, send: unexpected, poll: unexpected, checkBinding: unexpected }

test('each example and built-in template round trips without including unrelated flows or host data', () => {
  const examples = readdirSync('examples').filter((f) => f.endsWith('.orcaflow'))
  assert.ok(examples.length >= 5)
  for (const path of examples) {
    const file = parseTemplate('\uFEFF' + readFileSync('examples/' + path, 'utf8'))
    assert.deepEqual(parseTemplate(exportTemplate(file.flows[0], file.flows)), file)
  }
  for (const flow of templates()) {
    const input = { ...flow, sessionId: 'private', commandsConfirmed: true }
    assert.deepEqual(parseTemplate(exportTemplate(input, templates())).flows, [flow])
  }
  assert.throws(() => exportTemplate({ ...templates()[0], edges: [] }, []), /连接/)
})

test('import twice concurrently creates new, durable graphs and never reuses command approval', async () => {
  const storage = new Map()
  const call = host(chat, undefined, storage)
  const before = await call('library')
  const text = example()
  const [one, two] = await Promise.all([
    call('importTemplates', { text }),
    call('importTemplates', { text }),
  ])
  const restored = host(chat, undefined, storage)
  const after = await restored('library')
  assert.deepEqual(after.flows.slice(0, before.flows.length), before.flows)
  assert.deepEqual(after.runs, [])
  assert.deepEqual(await restored('triggers'), [])
  assert.equal(after.flows.length, before.flows.length + 4)
  assert.equal(new Set(after.flows.map((f) => f.id)).size, after.flows.length)
  assert.equal(new Set(after.flows.map((f) => f.name)).size, after.flows.length)
  const childIds = new Set<string>()
  for (const root of [one, two]) {
    const child = root.nodes.find((n) => n.kind === 'subflow')!
    childIds.add(child.flowId)
    assert.notEqual(child.flowId, 'npm-tests')
    const { dependencies, flow } = compileFlow(root, after.flows)
    assert.equal(flow.nodes.find(isCommand)?.command, 'npm test')
    await assert.rejects(restored('start', { ...start, flowId: root.id, dependencies }), /命令/)
  }
  assert.equal(childIds.size, 2)
})

test('nested shared references are copied once and never bound to a local ID', async () => {
  const [root, child] = parseTemplate(example()).flows
  const parent: Workflow = {
    ...child,
    id: 'quick',
    name: '快速开发',
    version: 17,
    nodes: [
      newNode('start', 0, 0, 'start'),
      { ...newNode('subflow', 0, 1, 'first'), kind: 'subflow', flowId: root.id },
      { ...newNode('subflow', 0, 2, 'second'), kind: 'subflow', flowId: child.id },
      newNode('end', 0, 3, 'end'),
    ],
    edges: [
      { source: 'start', target: 'first', port: 'next' },
      { source: 'first', target: 'second', port: 'next' },
      { source: 'second', target: 'end', port: 'next' },
    ],
  }
  const call = host(chat)
  const text = exportTemplate(parent, [parent, child, root, ...templates().slice(1)])
  assert.equal(parseTemplate(text).flows.length, 3)
  const copy = await call('importTemplates', { text })
  assert.notEqual(copy.id, 'quick')
  assert.equal(copy.version, 1)
  const { flows } = await call('library')
  const compiled = compileFlow(copy, flows).flow
  assert.equal(compiled.nodes.filter((n) => n.kind === 'test').length, 2)
  assert.equal(flows.length, 7)
})

test('malformed, oversized, unreferenced, cyclic, snapshot and authorization fields never persist', async () => {
  const call = host(chat)
  const before = await call('library')
  const file = parseTemplate(example())
  const [root, child] = file.flows
  const sub = root.nodes.find((n) => n.kind === 'subflow')!
  const change = (fields: object) => ({
    ...root,
    nodes: root.nodes.map((n) => (n === sub ? { ...n, ...fields } : n)),
  })
  for (const text of [
    'not JSON',
    '中'.repeat(Math.ceil(maxFileBytes / 3)),
    ...[
      { ...file, version: 2 },
      { ...file, commandsConfirmed: true },
      { ...file, flows: [root] },
      { ...file, flows: [root, child, child] },
      { ...file, flows: [root, child, templates()[0]] },
      { ...file, flows: [change({ flowId: root.id })] },
      { ...file, flows: [change({ boundary: 'enter' }), child] },
      { ...file, flows: [change({ sessionId: 'unexpected' }), child] },
      { ...file, flows: [root, { ...child, edges: [] }] },
    ].map((f) => JSON.stringify(f)),
  ])
    await assert.rejects(call('importTemplates', { text }))
  assert.deepEqual(await call('library'), before)
})

test('template storage limits fail atomically and leave the write queue usable', async () => {
  const call = host(chat)
  const before = await call('library')
  const flow = templates()[0]
  flow.nodes = [
    newNode('start', 0, 0, 'start'),
    ...Array.from({ length: 12 }, (_, i) => ({
      ...newNode('agent', 0, i, 'a' + i),
      prompt: '长'.repeat(8000),
    })),
    newNode('end', 0, 13, 'end'),
  ]
  flow.edges = flow.nodes
    .slice(1)
    .map((n, i) => ({ source: flow.nodes[i].id, port: 'next', target: n.id }))
  await assert.rejects(call('importTemplates', { text: exportTemplate(flow, []) }), /上限/)
  assert.deepEqual(await call('library'), before)
  await call('importTemplates', { text: example() })
  assert.equal((await call('library')).flows.length, before.flows.length + 2)
})
