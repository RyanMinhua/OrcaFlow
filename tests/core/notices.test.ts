import test from 'node:test'
import assert from 'node:assert/strict'
import type { OrcaWorkerApi } from 'orca/worker'
import { attentionFor, notificationKinds } from '../../src/attention'
import { templates } from '../../src/templates'
import { createRun } from '../../src/worker/engine'
import { Notices } from '../../src/worker/notices'
import type { Execution, Run } from '../../src/protocol'
import { host, state } from '../host'

function task(status: Run['status']) {
  const run = createRun(
    templates().find((flow) => flow.id === 'tapd')!,
    { id: 'tree', name: 'main', branch: 'main', project: 'Demo', path: '/private' },
    state,
    'Private task description',
  )
  run.status = status
  return run
}

function observe() {
  const sent: { title: string; body: string }[] = []
  const counts: number[] = []
  const controller = new AbortController()
  const api = {
    host: {
      async call(method: string, args: { title: string; body: string; text: string }) {
        if (method === 'notifications.show') sent.push(args)
        if (method === 'statusBar.update') counts.push(Number(args.text.split(' ')[2]))
        return { delivered: true }
      },
    },
  }
  const notices = new Notices(api as unknown as OrcaWorkerApi, controller.signal)
  return { notices, sent, counts, controller }
}

test('pending categories follow the actual exit and graph even after renaming nodes', () => {
  const run = task('waiting')
  const [, , proposal, , review, acceptance] = run.flow.nodes
  for (const node of run.flow.nodes) node.name = 'custom'
  run.current = proposal.id
  assert.equal(attentionFor(run)?.kind, 'approval')
  run.current = acceptance.id
  assert.equal(attentionFor(run)?.kind, 'acceptance')
  const step: Execution = {
    nodeId: review.id,
    attempt: 1,
    status: 'success',
    startedAt: 0,
    output: '',
    turns: [{ input: '' }],
    exit: 'manual',
  }
  run.steps = [step, { ...step, nodeId: acceptance.id, status: 'waiting' }]
  assert.equal(attentionFor(run)?.kind, 'review')
  run.current = review.id
  run.gate = '已达自动返工上限 3 次'
  assert.deepEqual(attentionFor(run), { kind: 'review', reason: run.gate })
  run.status = 'running'
  run.blocked = '请在 Orca 会话中回答问题'
  assert.equal(attentionFor(run)?.kind, 'question')
  run.blocked = '等待 Orca 会话授权'
  assert.equal(attentionFor(run)?.kind, 'permission')
})

test('coalesces different categories, removes resolved tasks and does not repeat unchanged events', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { notices, sent, counts } = observe()
  const paused = task('paused')
  const failed = task('failed')
  failed.error = 'private error from the backend'
  const done = task('completed')
  const stopped = task('paused')
  notices.update(paused, 1)
  notices.update(failed, 2)
  notices.update(done, 2)
  notices.update(stopped, 3)
  stopped.status = 'stopped'
  notices.update(stopped, 2)
  notices.update(failed, 2)
  assert.deepEqual(counts, [1, 2, 3, 2])
  assert.equal(sent.length, 0)
  t.mock.timers.tick(300)
  assert.deepEqual(sent, [
    {
      title: 'Orca Flow · 3 项任务有更新',
      body: '任务已暂停 1 · 执行异常 1 · 任务已完成 1',
    },
  ])
  notices.update(done, 2)
  notices.update(failed, 2)
  t.mock.timers.tick(300)
  assert.equal(sent.length, 1)
  paused.status = 'running'
  notices.update(paused, 1)
  paused.status = 'paused'
  notices.update(paused, 2)
  t.mock.timers.tick(300)
  assert.equal(sent[1].title, 'Orca Flow · 任务已暂停')
  assert.doesNotMatch(JSON.stringify(sent), /private/i)
})

test('a muted category leaves status counts visible and a late mute or unload cancels queued notices', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { notices, sent, counts, controller } = observe()
  notices.configure(true, ['failed', 'paused'])
  notices.update(task('completed'), 0)
  notices.update(task('paused'), 1)
  notices.update(task('failed'), 2)
  notices.configure(true, ['failed'])
  t.mock.timers.tick(300)
  assert.deepEqual(
    sent.map((item) => item.title),
    ['Orca Flow · 执行异常'],
  )
  notices.update(task('failed'), 3)
  notices.configure(false)
  t.mock.timers.tick(300)
  notices.configure(true)
  notices.update(task('failed'), 4)
  controller.abort()
  t.mock.timers.tick(300)
  assert.equal(sent.length, 1)
  assert.deepEqual(counts, [0, 1, 2, 3, 4])
})

test('a parallel question still notifies when authorization notices are muted', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { notices, sent } = observe()
  const run = task('running')
  run.blocked = '主审 · 等待 Orca 会话授权；复审 · 请在 Orca 会话中回答问题'
  run.steps.push({
    nodeId: 'review',
    attempt: 1,
    status: 'running',
    startedAt: 0,
    output: '',
    turns: [{ input: '' }],
    reviewers: ['等待 Orca 会话授权', '请在 Orca 会话中回答问题'].map((blocked, index) => ({
      name: String(index),
      blocked,
      output: '',
      turns: [{ input: '' }],
      startedAt: 0,
    })),
  })
  notices.configure(true, ['question'])
  notices.update(run, 1)
  t.mock.timers.tick(300)
  assert.deepEqual(
    sent.map((item) => item.title),
    ['Orca Flow · 等待回答追问'],
  )
})

test('preferences persist independently of the previous boolean switch and reject invalid lists', async () => {
  const storage = new Map<string, unknown>([['notifications', false]])
  const chat = {
    launch: async () => 'chat',
    checkBinding: async () => {},
    send: async () => 'request',
    poll: async () => ({ done: false as const }),
  }
  const call = host(chat, undefined, storage)
  assert.deepEqual((await call('library')).notificationKinds, notificationKinds)
  await call('notifications', { kinds: ['permission', 'review'] })
  await assert.rejects(call('notifications', { kinds: [] }))
  await assert.rejects(call('notifications', { kinds: ['unknown' as 'review'] }))
  const restored = host(chat, undefined, storage)
  const data = await restored('library')
  assert.equal(data.notifications, false)
  assert.deepEqual(data.notificationKinds, ['permission', 'review'])
  await restored('notifications', { enabled: true })
  const after = await host(chat, undefined, storage)('library')
  assert.equal(after.notifications, true)
  assert.deepEqual(after.notificationKinds, data.notificationKinds)
})
