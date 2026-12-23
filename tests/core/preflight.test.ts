import assert from 'node:assert/strict'
import test from 'node:test'
import { newNode } from '../../src/flow'
import { preflight } from '../../src/preflight'
import { compileFlow } from '../../src/subflows'
import { tapdTemplate, templates } from '../../src/templates'

const catalog = {
  models: [{ id: 'codex-demo', efforts: ['high'] }],
  skills: [{ name: 'tdd', description: 'Test first' }],
  warnings: [],
}

test('defaults and command-only flows do not request a model or skill catalog', () => {
  const [flow] = templates()
  const defaults = preflight(flow)
  assert.equal(defaults.needsCatalog, false)
  assert.deepEqual(
    defaults.rows.map((r) => r.settings),
    ['Orca 默认模型', 'Orca 默认模型'],
  )
  flow.nodes = [newNode('command', 0, 0, 'cmd')]
  assert.deepEqual(preflight(flow), { rows: [], needsCatalog: false })
})

test('preflight handles subflows, reused models, and each parallel reviewer without changing settings', () => {
  const child = tapdTemplate()
  Object.assign(child.nodes[1], { model: 'codex-demo', effort: 'high', skills: ['tdd'] })
  Object.assign(child.nodes[3], { skills: ['project-skill'] })
  const reviewer = child.nodes[4]
  assert.equal(reviewer.kind, 'review')
  reviewer.model = 'codex-demo'
  reviewer.effort = 'low'
  reviewer.reviewers![0].model = 'unlisted'
  const root = templates()[0]
  root.nodes = [
    root.nodes[0],
    { ...newNode('subflow', 0, 1, 'call'), kind: 'subflow', flowId: child.id },
    root.nodes.at(-1)!,
  ]
  root.edges = [
    { source: 'start', target: 'call', port: 'next' },
    { source: 'call', target: 'end', port: 'next' },
  ]
  const { flow } = compileFlow(root, [child])
  const before = structuredClone(flow)
  const { rows, needsCatalog } = preflight(flow, catalog)
  assert.equal(needsCatalog, true)
  assert.deepEqual(flow, before)
  assert.equal(rows.length, 4)
  assert.equal(rows[0].settings, 'codex-demo · high · $tdd')
  assert.deepEqual(rows[0].warnings, [])
  assert.match(rows[1].settings, /沿用.*工单分析.*\$project-skill/)
  assert.match(rows[1].warnings[0], /project-skill/)
  assert.match(rows[2].name, /并行审查 \/ 主审/)
  assert.match(rows[2].warnings[0], /思考强度 low/)
  assert.match(rows[3].name, /回归检查/)
  assert.match(rows[3].warnings[0], /模型 unlisted/)
})

test('pending or unavailable catalogs leave the configured selections intact', () => {
  const flow = templates()[0]
  Object.assign(flow.nodes[1], { model: 'codex-demo', skills: ['tdd'] })
  const loading = preflight(flow)
  assert.equal(loading.needsCatalog, true)
  assert.deepEqual(loading.rows[0].warnings, [])
  const unavailable = preflight(flow, { ...catalog, skills: [], warnings: ['无法读取 Skill'] })
  assert.equal(unavailable.rows[0].settings, loading.rows[0].settings)
  assert.equal(unavailable.rows[0].warnings.length, 1)
  assert.match(unavailable.rows[0].warnings[0], /tdd/)
})
