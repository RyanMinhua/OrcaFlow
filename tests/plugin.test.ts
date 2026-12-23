// Copied alongside the production worker and run by 'orca plugin test dist'.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { deflateRawSync } from 'node:zlib'
// @ts-expect-error generated ESM bundle
import * as main from './worker.mjs'

test('templates persist and notify other Orca frames', async () => {
  const w = await mountWorker(main)
  const { flows } = await w.request('library')
  assert.equal(flows[0].name, '快速开发')
  const saved = await w.request('save', { ...flows[0], name: '新流程', id: 'copy', version: 0 })
  assert.equal(saved.version, 1)
  assert.equal((await w.request('library')).flows.at(-1)?.name, '新流程')
  assert.deepEqual(w.posts, [{ event: 'changed', payload: { id: 'copy' } }])
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('only local Git worktrees are offered', async () => {
  const w = await mountWorker(main)
  const row = {
    id: 'tree',
    name: 'main',
    kind: 'worktree',
    hostId: 'local',
    path: '/project',
    branch: 'refs/heads/main',
  }
  w.host.respond('workspace.list', {
    workspaces: [row, { ...row, kind: 'folder' }, { ...row, hostId: 'ssh:remote' }],
    truncated: false,
  })
  w.host.respond('workspace.readContext', {
    workspaceId: 'tree',
    branch: 'main',
    displayName: 'main',
    terminals: [],
  })
  const result = await w.request('worktrees')
  assert.equal(result.active, 'tree')
  assert.equal(result.trees.length, 1)
  assert.equal(result.trees[0].branch, 'main')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('a pre-upgrade library gains TAPD once and starts with no scheduled work', async () => {
  const old = await mountWorker(main)
  const original = (await old.request('library')).flows.filter((f) => f.id !== 'tapd')
  await old.deactivate()
  const host = mockHost({ storage: { templates: original } })
  const w = await mountWorker(main, { host })
  const { flows } = await w.request('library')
  assert.deepEqual(flows.slice(0, original.length), original)
  const tapd = flows.find((f) => f.id === 'tapd')!
  const review = tapd.nodes.find((n) => n.kind === 'review')
  assert.equal(review?.reviewers?.[0].name, '回归检查')
  assert.deepEqual(await w.request('triggers'), [])
  assert.equal((await w.request('statistics', {})).total, 0)
  await w.request('remove', { id: tapd.id, version: tapd.version })
  await w.deactivate()
  const after = await mountWorker(main, { host })
  assert.deepEqual((await after.request('library')).flows, original)
  assert.deepEqual(after.refusals, [])
  await after.deactivate()
})

test('a restored approval updates the status bar and posts a private completion notification', async () => {
  const run = {
    id: 'paused',
    revision: 1,
    status: 'waiting',
    current: 'approve',
    createdAt: 1,
    requirement: 'private input',
    bindings: {},
    reworks: {},
    feedback: '',
    events: [],
    gate: '等待人工确认',
    tree: { id: 'tree', path: '/demo', project: 'Demo', name: 'main', branch: 'main' },
    baseline: { head: 'abc', branch: 'main', total: 0, changes: [], fingerprint: 'state' },
    flow: {
      id: 'audit',
      version: 1,
      name: '验收',
      description: '',
      nodes: [
        { id: 'start', kind: 'start', name: '开始', x: 0, y: 0 },
        { id: 'approve', kind: 'approval', name: '验收', prompt: '请核对', x: 0, y: 144 },
        { id: 'end', kind: 'end', name: '结束', x: 0, y: 288 },
      ],
      edges: [
        { source: 'start', port: 'next', target: 'approve' },
        { source: 'approve', port: 'approve', target: 'end' },
      ],
    },
    steps: [
      {
        nodeId: 'start',
        attempt: 1,
        status: 'success',
        startedAt: 1,
        finishedAt: 2,
        exit: 'next',
        output: 'private input',
        turns: [{ input: 'private input' }],
      },
      {
        nodeId: 'approve',
        attempt: 1,
        status: 'waiting',
        startedAt: 2,
        output: 'private input',
        turns: [{ input: '请核对' }],
      },
    ],
  }
  const host = mockHost({
    storage: { 'run.paused': deflateRawSync(JSON.stringify(run)).toString('base64') },
    results: { 'statusBar.update': { ok: true }, 'notifications.show': { delivered: true } },
  })
  const w = await mountWorker(main, { host })
  assert.equal((await w.request('library')).runs[0].status, 'waiting')
  await w.request('control', { id: run.id, revision: 1, action: 'approve' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal((await w.request('run', { id: run.id })).status, 'completed')
  const stats = await w.request('statistics', { flowId: run.flow.id })
  assert.equal(stats.states.completed, 1)
  assert.equal(stats.nodes[0].name, '验收')
  assert.equal(JSON.stringify(stats).includes(run.requirement), false)
  assert.deepEqual(
    host.callsOf('statusBar.update').map((p) => (p as { visible: boolean }).visible),
    [true, false],
  )
  await new Promise<void>((resolve) => setTimeout(resolve, 350))
  assert.deepEqual(host.callsOf('notifications.show'), [
    { title: 'Orca Flow · 任务已完成', body: 'Demo / main · 验收' },
  ])
  await w.request('notifications', { enabled: false })
  await w.request('removeRun', { id: run.id })
  assert.equal(host.data().storage.notifications, false)
  assert.equal((await w.request('library')).runs.length, 0)
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})
