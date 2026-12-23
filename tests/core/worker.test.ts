import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { host, start } from '../host'
import type { Chat } from '../../src/worker/cli'
import type { Run } from '../../src/protocol'

const chat: Chat = {
  launch: async () => crypto.randomUUID(),
  checkBinding: async () => {},
  send: async () => crypto.randomUUID(),
  poll: async () => ({ done: true, output: 'text' }),
}

test('template writes serialize, stale tabs cannot overwrite and drafts cannot run', async () => {
  const call = host(chat)
  const [flow] = (await call('library')).flows
  const results = await Promise.allSettled([call('save', flow), call('save', flow)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(call('start', start), /版本/)
  const copy = await call('save', { ...flow, version: 0, id: 'draft', edges: [] })
  await assert.rejects(call('start', { ...start, flowId: copy.id }), /连接/)
  await call('remove', { id: copy.id, version: copy.version })
  assert.equal((await call('library')).flows.length, 4)
})

test('recheck worktree and fingerprint, serialize one run per path, distinct paths can proceed', async () => {
  const call = host(chat)
  await assert.rejects(call('start', { ...start, treeId: 'path:/tmp' }), /Worktree/)
  await assert.rejects(call('start', { ...start, fingerprint: 'changed' }), /基线/)
  const results = await Promise.allSettled([
    call('start', start),
    call('start', start),
    call('start', { ...start, treeId: 'other' }),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2)
  assert.equal((await call('library')).runs.length, 2)
})
test('a restored approval keeps the original flow snapshot, never resends, and can release its lock', async () => {
  const storage = new Map()
  const call = host(chat, undefined, storage)
  const { id } = await call('start', start)
  let run: Run
  do {
    await setImmediate()
    run = await call('run', { id })
  } while (run.status === 'running')
  assert.equal(run.status, 'waiting')
  await call('save', { ...run.flow, name: '新版本' })
  const restored = host(chat, undefined, storage)
  const saved = await restored('run', { id })
  assert.deepEqual(saved, run)
  assert.notEqual(saved.flow.name, (await restored('library')).flows[0].name)
  const stopped = await restored('control', { id, action: 'stop', revision: saved.revision })
  assert.equal(stopped.status, 'stopped')
  const newer = await restored('start', { ...start, version: 2 })
  assert.deepEqual(await restored('run', { id }), stopped)
  assert.equal((await restored('library')).runs.length, 2)
  await assert.rejects(restored('start', { ...start, version: 2 }), /正在执行/)
  await assert.rejects(restored('removeRun', { id: newer.id }), /已结束/)
  await restored('removeRun', { id })
  await assert.rejects(restored('run', { id }), /删除/)
  const again = host(chat, undefined, storage)
  assert.deepEqual(
    (await again('library')).runs.map((r) => r.id),
    [newer.id],
  )
})

test('oversized replies stop safely, preserve receipts and remain visible after reopen', async () => {
  const storage = new Map()
  let sends = 0
  const call = host(
    {
      ...chat,
      send: async () => String(++sends),
      poll: async () => ({ done: true, output: '答'.repeat(350000) }),
    },
    undefined,
    storage,
  )
  const { id } = await call('start', start)
  await setImmediate()
  const restored = host(chat, undefined, storage)
  const run = await restored('run', { id })
  assert.equal(run.status, 'failed')
  assert.match(run.error!, /存储上限/)
  assert.equal(run.steps.at(-1)?.turns[0].requestId, '1')
  assert.equal(sends, 1)
  assert.ok(JSON.stringify(run).length < 10000)
  const stopped = await restored('control', { id, revision: run.revision, action: 'release' })
  assert.equal(stopped.status, 'stopped')
})

test('an interrupted worker observes the exact receipt, pauses, and never replays an accepted message', async () => {
  const storage = new Map()
  let sends = 0
  const call = host(
    { ...chat, send: async () => String(++sends), poll: async () => new Promise(() => {}) },
    undefined,
    storage,
  )
  const { id } = await call('start', start)
  await setImmediate()
  const polls: string[] = []
  const restored = host(
    {
      ...chat,
      send: async () => String(++sends),
      poll: async (_session, request) => {
        polls.push(request)
        return { done: true, output: 'original answer' }
      },
    },
    undefined,
    storage,
  )
  await restored('library')
  await setImmediate()
  const run = await restored('run', { id })
  assert.equal(run.status, 'paused')
  assert.equal(run.current, 'review')
  assert.deepEqual(polls, ['1'])
  assert.equal(run.steps.at(-1)?.output, 'original answer')
  assert.equal(run.steps.at(-1)?.turns[0].requestId, '1')
  assert.equal(sends, 1)
  await restored('control', { id, revision: run.revision, action: 'resume' })
  await setImmediate()
  assert.equal((await restored('run', { id })).status, 'waiting')
  assert.deepEqual(polls, ['1', '2', '3'])
})

test('reading a failed request after reboot marks the missing pre-change snapshot instead of sampling late', async () => {
  const storage = new Map<string, unknown>()
  const call = host(
    {
      ...chat,
      poll: async () => {
        throw Error('offline')
      },
    },
    undefined,
    storage,
  )
  const { id } = await call('start', start)
  await setImmediate()
  const failed = await call('run', { id })
  assert.equal(failed.status, 'failed')
  let snapshots = 0
  const restored = host(chat, undefined, storage, {
    track: async () => {
      snapshots++
      return async () => ({ files: [] })
    },
  })
  await restored('control', { id, revision: failed.revision, action: 'retry' })
  await setImmediate()
  const run = await restored('run', { id })
  assert.match(run.steps[1].changes?.warning ?? '', /缺少/)
  assert.equal(snapshots, 1) // Only the new review gets a fresh baseline.
})
