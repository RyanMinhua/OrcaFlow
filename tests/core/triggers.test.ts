import assert from 'node:assert/strict'
import test from 'node:test'
import type { JsonValue } from 'orca/worker'
import type { Baseline } from '../../src/protocol'
import {
  triggerError,
  type TriggerInput,
  type TriggerRecord,
  type TriggerSpec,
} from '../../src/triggers'
import { TriggersScheduler } from '../../src/worker/triggers'

const minute = 60_000
const at = (day: number, hour: number, minutes = 0) => new Date(2026, 7, day, hour, minutes).getTime()
const tree = { id: 'tree', name: 'dev', project: 'Demo', path: '/demo', branch: 'main' }
const baseline: Baseline = {
  branch: 'main',
  head: 'initial',
  changes: [],
  total: 0,
  fingerprint: 'clean',
}
const once: TriggerSpec = { kind: 'once', clean: true, at: at(1, 9) }
const daily: TriggerSpec = { kind: 'daily', clean: false, time: '09:00' }
const head: TriggerSpec = { kind: 'head', clean: true }
const input: TriggerInput = {
  flowId: 'quick',
  version: 1,
  signature: 'original',
  tree,
  requirement: '检查变更',
  spec: once,
}

function fixture(spec: TriggerSpec = once) {
  const state = {
    saved: null as JsonValue,
    now: at(1, 8),
    inspections: 0,
    writes: 0,
    started: [] as TriggerRecord[],
    current: { tree: { ...tree }, baseline: { ...baseline }, version: 1, signature: input.signature },
  }
  const options = {
    storage: {
      get: async () => structuredClone(state.saved),
      set: async (_: string, value: JsonValue) => {
        state.saved = structuredClone(value)
        state.writes++
      },
    },
    now: () => state.now,
    changed: () => {},
    inspect: async () => {
      state.inspections++
      return structuredClone(state.current)
    },
    launch: async (row: TriggerRecord, _baseline: Baseline) => {
      state.started.push(row)
      return 'run' + state.started.length
    },
  }
  const scheduler = new TriggersScheduler(options)
  return {
    state,
    options,
    scheduler,
    create: () => scheduler.create({ ...input, spec }, baseline),
    latest: async () => (await scheduler.list())[0],
    reload: () => new TriggersScheduler(options),
  }
}

test('once persists a claim before one launch, even with concurrent ticks and a worker restart', async () => {
  const { state, options, scheduler, create, latest, reload } = fixture()
  let claimed: TriggerRecord | undefined
  const launch = options.launch
  options.launch = async (r, b) => {
    claimed = await latest()
    return launch(r, b)
  }
  const record = await create()
  record.requirement = 'edited by another panel'
  await scheduler.tick()
  assert.equal(state.inspections, 0)
  state.now = at(1, 9)
  await Promise.all([scheduler.tick(), scheduler.tick()])
  assert.equal(claimed?.last?.state, 'reserved')
  assert.equal(claimed?.launching, true)
  assert.equal(claimed?.enabled, false)
  const restored = reload()
  await restored.tick()
  const [done] = await restored.list()
  assert.equal(state.started.length, 1)
  assert.equal(state.started[0].requirement, input.requirement)
  assert.equal(done.last?.runId, 'run1')
  assert.equal(done.enabled, false)
  state.now = at(1, 8)
  await assert.rejects(restored.control({ ...done, action: 'resume' }), /未来/)
})

test('daily follows local dates, consumes only the latest occurrence, skips old slots and paused days', async () => {
  const { state, scheduler, create, latest } = fixture(daily)
  assert.equal((await create()).nextAt, at(1, 9))
  state.now = at(5, 9, 2)
  await scheduler.tick()
  assert.equal((await latest()).nextAt, at(6, 9))
  state.now = at(5, 8)
  await scheduler.tick()
  assert.equal(state.started.length, 1)
  state.now = at(6, 9, 6)
  await scheduler.tick()
  assert.equal((await latest()).last?.state, 'skipped')
  assert.equal((await latest()).nextAt, at(7, 9))
  await scheduler.control({ ...(await latest()), action: 'pause' })
  state.now = at(9, 9, 1)
  await scheduler.tick()
  await scheduler.control({ ...(await latest()), action: 'resume' })
  assert.equal((await latest()).nextAt, at(10, 9))
  await scheduler.tick()
  assert.equal(state.started.length, 1)
  state.now = at(10, 9)
  await scheduler.tick()
  assert.equal(state.started.length, 2)
})

test('a missed one-shot never fires on reopening, including if Git runs beyond the grace window', async () => {
  for (const lateInspection of [true, false]) {
    const { state, options, scheduler, create, latest } = fixture()
    await create()
    if (lateInspection)
      options.inspect = async () => {
        state.now = at(1, 9, 9)
        return state.current
      }
    state.now = at(1, 9, lateInspection ? 0 : 9)
    await scheduler.tick()
    assert.equal((await latest()).enabled, false)
    assert.match((await latest()).last!.message, /错过/)
    assert.equal(state.started.length, 0)
  }
})

test('HEAD polling debounces changes, skips dirty slots and never replays an observed HEAD', async () => {
  const { state, scheduler, create, reload, latest } = fixture(head)
  await create()
  await scheduler.tick()
  state.current.baseline.head = 'second'
  state.current.baseline.total = 1
  await scheduler.tick()
  assert.equal(state.inspections, 1)
  state.now += minute
  await scheduler.tick()
  assert.equal((await latest()).head, 'second')
  assert.match((await latest()).last!.message, /未提交/)
  state.current.baseline.total = 0
  state.now += minute
  await scheduler.tick()
  assert.equal(state.started.length, 0)
  state.current.baseline.head = 'third'
  state.now += minute
  await scheduler.tick()
  assert.equal((await latest()).head, 'third')
  await reload().tick()
  assert.equal(state.started.length, 1)
  await scheduler.control({ ...(await latest()), action: 'pause' })
  state.current.baseline.head = 'fourth'
  await scheduler.control({ ...(await latest()), action: 'resume' })
  await scheduler.tick()
  assert.equal(state.started.length, 1)
  assert.equal((await latest()).head, 'fourth')
})

test('changed root, path, branch, dependency or root version disables a rule before launch', async () => {
  for (const key of ['tree', 'path', 'branch', 'git', 'signature', 'version']) {
    const { state, scheduler, create, latest } = fixture(daily)
    await create()
    if (key === 'tree') state.current.tree.id = 'another'
    if (key === 'path') state.current.tree.path = '/different'
    if (key === 'branch') state.current.tree.branch = 'other'
    if (key === 'git') state.current.baseline.branch = 'other'
    if (key === 'signature') state.current.signature = 'dependency updated'
    if (key === 'version') state.current.version++
    state.now = at(1, 9)
    await scheduler.tick()
    const row = await latest()
    assert.equal(row.enabled, false)
    assert.equal(row.last?.state, 'error')
    await assert.rejects(scheduler.control({ ...row, action: 'resume' }), /变化/)
    assert.equal(state.started.length, 0)
  }
})

test('pause and remove during Git inspection win over stale ticks and stale controls', async () => {
  for (const action of ['pause', 'remove'] as const) {
    const { state, scheduler, create, options } = fixture(daily)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    options.inspect = async () => {
      entered.resolve()
      await resume.promise
      return state.current
    }
    const row = await create()
    state.now = at(1, 9)
    const pending = scheduler.tick()
    await entered.promise
    await scheduler.control({ ...row, action })
    resume.resolve()
    await pending
    assert.equal(state.started.length, 0)
    assert.equal((await scheduler.list()).length, action === 'pause' ? 1 : 0)
    await assert.rejects(scheduler.control({ ...row, action: 'remove' }), /变化/)
  }
})

test('transient launch failures consume one slot, with no retry until a new occurrence', async () => {
  const { state, scheduler, create, options, latest, reload } = fixture(daily)
  const launch = options.launch
  let requests = 0
  options.launch = async () => {
    requests++
    throw Error('Worktree 被占用')
  }
  await create()
  state.now = at(1, 9)
  await scheduler.tick()
  await scheduler.tick()
  const restored = reload()
  await restored.tick()
  assert.equal(requests, 1)
  assert.match((await latest()).last!.message, /占用/)
  state.now = at(2, 9)
  options.launch = launch
  await restored.tick()
  assert.equal(state.started.length, 1)
})

test('a missing trigger receipt cannot silently replay after recovery or overwrite a running row', async () => {
  const { state, scheduler, create, options, latest, reload } = fixture(daily)
  const set = options.storage.set
  const launch = options.launch
  let guarded = false
  options.launch = async (row, b) => {
    const active = await latest()
    await assert.rejects(scheduler.control({ ...active, action: 'remove' }), /正在启动/)
    await assert.rejects(create(), /重复/)
    guarded = true
    options.storage.set = async () => {
      throw Error('断开')
    }
    return launch(row, b)
  }
  await create()
  state.now = at(1, 9)
  await assert.rejects(scheduler.tick(), /断开/)
  assert.equal(guarded, true)
  options.storage.set = set
  options.launch = launch
  const restored = reload()
  state.now = at(2, 9)
  await restored.tick()
  const [reserved] = await restored.list()
  assert.equal(reserved.last?.state, 'reserved')
  assert.equal(reserved.launching, undefined)
  assert.equal(reserved.enabled, false)
  assert.equal(state.started.length, 1)
  await restored.control({ ...reserved, action: 'resume' })
  state.now = at(3, 9)
  await reload().tick()
  assert.equal(state.started.length, 2)
})

test('paused copies cannot be enabled twice and stale records never pass an exclusive launch check', async () => {
  const { scheduler, state, create, latest } = fixture(head)
  const original = await create()
  await scheduler.control({ ...original, action: 'pause' })
  const paused = await latest()
  const copy = await create()
  await assert.rejects(scheduler.control({ ...paused, action: 'resume' }), /重复/)
  await scheduler.control({ ...copy, action: 'remove' })
  await scheduler.control({ ...paused, action: 'resume' })
  state.current.baseline.head = 'second'
  await scheduler.tick()
  assert.equal(state.started.length, 1)
  assert.equal(state.started[0].id, original.id)
})

test('an inspection failure suspends HEAD polling until the user rechecks the workspace', async () => {
  const { scheduler, state, options, create, latest } = fixture(head)
  const inspect = options.inspect
  options.inspect = async () => {
    state.inspections++
    throw Error('读取工作区失败')
  }
  await create()
  await scheduler.tick()
  state.now += 2 * minute
  await scheduler.tick()
  const failed = await latest()
  assert.equal(state.inspections, 1)
  assert.equal(failed.enabled, false)
  assert.match(failed.last?.message ?? '', /读取工作区失败/)
  options.inspect = inspect
  await scheduler.control({ ...failed, action: 'resume' })
  assert.equal((await latest()).enabled, true)
  assert.equal(state.started.length, 0)
})

test('reservation lost in transport: never launch without a receipt and do not hammer storage', async () => {
  const { state, scheduler, create, options, latest } = fixture()
  await create()
  const set = options.storage.set
  options.storage.set = async (key, value) => {
    await set(key, value)
    throw Error('write response lost')
  }
  state.now = at(1, 9)
  await assert.rejects(scheduler.tick(), /response lost/)
  await scheduler.tick()
  assert.equal(state.writes, 2)
  state.now += 2 * minute
  await scheduler.tick()
  assert.equal(state.started.length, 0)
  assert.equal((await latest()).enabled, false)
})

test('serialize duplicate creates, reject invalid clocks, preserve bad storage and enforce its byte budget', async () => {
  const { scheduler, create, state, reload } = fixture()
  assert.match(triggerError({ ...once, at: NaN }, state.now)!, /未来/)
  assert.match(triggerError({ ...daily, time: '24:01' }, state.now)!, /每天/)
  const results = await Promise.allSettled([create(), create()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  for (let i = 0; i < 5; i++)
    await scheduler.create({ ...input, requirement: String(i) + '变'.repeat(11990) }, baseline)
  await assert.rejects(scheduler.create({ ...input, requirement: '字'.repeat(12000) }, baseline), /空间/)
  assert.equal((await reload().list()).length, 6)
  state.saved = ['bad data']
  const damaged = reload()
  await assert.rejects(damaged.tick(), /保留原数据/)
  await assert.rejects(damaged.create(input, baseline), /保留原数据/)
  assert.deepEqual(state.saved, ['bad data'])
})
