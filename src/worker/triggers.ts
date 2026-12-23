import type { OrcaWorkerApi } from 'orca/worker'
import { uid } from '../flow'
import type { Baseline, Worktree } from '../protocol'
import {
  triggerControl,
  triggerError,
  triggerInput,
  triggerRecord,
  type TriggerControl,
  type TriggerInput,
  type TriggerRecord,
} from '../triggers'
import { pathKey } from './cli'

type Options = {
  storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>
  inspect: (record: TriggerRecord) => Promise<{
    tree: Worktree
    baseline: Baseline
    version: number
    signature: string
  }>
  launch: (record: TriggerRecord, baseline: Baseline) => Promise<string>
  changed: () => void
  now?: () => number
}
type Result = NonNullable<TriggerRecord['last']>
const key = 'triggers'
const limit = 24
const stored = triggerRecord.array().max(limit)
const grace = 5 * 60_000
const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 240)

function checkDuplicate(rows: TriggerRecord[], input: TriggerInput, except?: string) {
  if (
    rows.some(
      (r) =>
        r.id !== except &&
        (r.enabled || r.last?.state === 'reserved') &&
        r.tree.id === input.tree.id &&
        r.flowId === input.flowId &&
        r.requirement === input.requirement &&
        JSON.stringify(r.spec) === JSON.stringify(input.spec),
    )
  )
    throw Error('已有相同的触发器，请勿重复添加')
}

// Use the local calendar, not a fixed 24-hour interval. A sleeping host consumes
// at most the latest wall-clock occurrence and never replays a backlog.
function daily(time: string, now: number) {
  const [hour, minute] = time.split(':').map(Number)
  const date = new Date(now)
  const at = (offset: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour, minute).getTime()
  const today = at(0)
  return now < today ? { last: at(-1), next: today } : { last: today, next: at(1) }
}

function cursor({ spec, tree }: TriggerInput, baseline: Baseline, now: number) {
  const error = triggerError(spec, now)
  if (error) throw Error(error)
  if (baseline.branch !== tree.branch || !baseline.head) throw Error('请重新核对 Worktree 基线')
  if (spec.kind === 'head') return { head: baseline.head }
  return { nextAt: spec.kind === 'once' ? spec.at : daily(spec.time, now).next }
}

export class TriggersScheduler {
  private readonly now: () => number
  private rows?: TriggerRecord[]
  private writing = Promise.resolve()
  private checking?: Promise<void>
  private lastPoll = new Map<string, number>()
  private launching?: string
  private retryAt = 0

  constructor(private options: Options) {
    this.now = options.now ?? Date.now
  }

  // Serialize storage writes, but never hold a write lock over Git or Orca calls.
  // Control requests can therefore cancel a trigger while inspection is in flight.
  private serial<T>(action: (rows: TriggerRecord[]) => Promise<T>) {
    const work = this.writing.then(async () => {
      if (!this.rows) {
        const saved = await this.options.storage.get(key)
        const parsed = stored.safeParse(saved ?? [])
        if (!parsed.success || new Set(parsed.data.map((r) => r.id)).size !== parsed.data.length)
          throw Error('无法读取触发器记录，已保留原数据并停止触发')
        this.rows = parsed.data
      }
      return action(this.rows)
    })
    this.writing = work.then(
      () => {},
      () => {},
    )
    return work
  }

  private async persist(next: TriggerRecord[]) {
    if (Buffer.byteLength(JSON.stringify(next)) > 245_000) throw Error('触发器记录超出存储上限')
    try {
      await this.options.storage.set(key, next)
    } catch (error) {
      // A transport error may follow a successful write. Read back the cursor
      // from storage before the next operation instead of retrying from memory.
      this.rows = undefined
      throw error
    }
    this.rows = next
    this.options.changed()
  }

  list() {
    return this.serial(async (rows) => {
      const result = structuredClone(rows)
      const active = result.find((r) => r.id === this.launching && r.last?.state === 'reserved')
      if (active) active.launching = true
      return result
    })
  }

  create(input: TriggerInput, baseline: Baseline) {
    return this.serial(async (rows) => {
      const data = triggerInput.parse(input)
      if (rows.length >= limit) throw Error('最多保留 ' + limit + ' 个触发器，请先删除不需要的记录')
      checkDuplicate(rows, data)
      const row: TriggerRecord = {
        ...data,
        id: uid(),
        revision: 1,
        enabled: true,
        ...cursor(data, baseline, this.now()),
      }
      const next = [row, ...rows]
      // Reserve space for one bounded outcome per trigger, including escaped text.
      if (Buffer.byteLength(JSON.stringify(next)) > 200_000)
        throw Error('触发器空间不足，请缩短需求或删除不再使用的触发器')
      await this.persist(next)
      return structuredClone(row)
    })
  }

  private async inspect(record: TriggerRecord) {
    const { tree, baseline, version, signature } = await this.options.inspect(record)
    if (
      tree.id !== record.tree.id ||
      tree.branch !== record.tree.branch ||
      pathKey(tree.path) !== pathKey(record.tree.path) ||
      baseline.branch !== tree.branch ||
      !baseline.head
    )
      throw Error('Worktree 或分支已变化，请重新核对')
    if (record.signature !== signature || record.version !== version)
      throw Error('流程或子流程已变化，请重新创建触发器')
    return baseline
  }

  async control(input: TriggerControl): Promise<null> {
    const { action, id, revision } = triggerControl.parse(input)
    const current = (rows: TriggerRecord[]) => {
      const row = rows.find((r) => r.id === id)
      if (!row || row.revision !== revision) throw Error('触发器已变化，请刷新后操作')
      if (this.launching === id) throw Error('触发器正在启动任务，请稍后操作')
      if (action === 'resume' && row.spec.kind === 'once' && (row.last || row.spec.at <= this.now()))
        throw Error('单次触发已结束，请重新选择未来的执行时间')
      if ((action === 'pause' && !row.enabled) || (action === 'resume' && row.enabled))
        throw Error('触发器状态已变化，请刷新后操作')
      return row
    }
    const baseline = action === 'resume' ? await this.inspect(current(await this.list())) : undefined
    return this.serial(async (rows) => {
      const row = current(rows)
      if (baseline) checkDuplicate(rows, row, id)
      const updated: TriggerRecord = {
        ...row,
        revision: revision + 1,
        enabled: action === 'resume',
        ...(baseline ? cursor(row, baseline, this.now()) : {}),
      }
      if (baseline && row.last?.state === 'reserved')
        updated.last = { ...row.last, state: 'error', message: '上次启动结果未确认，未自动重试' }
      await this.persist(
        action === 'remove'
          ? rows.filter((r) => r.id !== id)
          : rows.map((r) => (r === row ? updated : r)),
      )
      this.lastPoll.delete(id)
      return null
    })
  }

  tick(): Promise<void> {
    if (this.checking) return this.checking
    if (this.retryAt > this.now()) return Promise.resolve()
    this.checking = this.check()
      .catch((error) => {
        this.retryAt = this.now() + 60_000
        throw error
      })
      .finally(() => {
        this.checking = undefined
      })
    return this.checking
  }

  private async check() {
    // Check due times first, ahead of any slow Git polling. Controls can have
    // changed a later record during the previous one's check.
    const rows = (await this.list()).filter((r) => r.enabled)
    rows.sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity))
    for (const record of rows) {
      if (!this.rows?.some((r) => r.id === record.id && r.revision === record.revision)) continue
      const now = this.now()
      if (record.spec.kind === 'head') {
        const last = this.lastPoll.get(record.id)
        if (last !== undefined && now >= last && now - last < 60_000) continue
        this.lastPoll.set(record.id, now)
      } else if (record.nextAt! > now) continue
      await this.fire(record, now)
    }
  }

  private update(row: TriggerRecord, next: TriggerRecord) {
    return this.serial(async (rows) => {
      const current = rows.find((r) => r.id === row.id)
      if (current?.revision !== row.revision) return false
      if (next.last?.state === 'reserved') this.launching = row.id
      await this.persist(rows.map((r) => (r === current ? next : r)))
      return true
    })
  }

  private async fire(record: TriggerRecord, at: number) {
    const { spec } = record
    const schedule = spec.kind === 'daily' ? daily(spec.time, at) : undefined
    const due = schedule?.last ?? record.nextAt
    const next = {
      ...record,
      revision: record.revision + 1,
      enabled: spec.kind !== 'once',
      ...(schedule ? { nextAt: schedule.next } : {}),
    }
    const late = () => due !== undefined && (due < record.nextAt! || this.now() - due > grace)
    const skip = (reason: string) =>
      this.update(record, { ...next, last: { at, state: 'skipped', message: reason } })
    if (late()) return skip('已错过计划时间，本次跳过')
    let baseline: Baseline
    try {
      baseline = await this.inspect(record)
    } catch (error) {
      return this.update(record, {
        ...next,
        enabled: false,
        last: { at, state: 'error', message: message(error) },
      })
    }
    if (late()) return skip('已错过计划时间，本次跳过')
    if (spec.kind === 'head') {
      if (record.head === baseline.head) return
      next.head = baseline.head
    }
    if (spec.clean && baseline.total !== 0) return skip('工作区有未提交变更，本次跳过')

    // Commit the cursor BEFORE launching. If the worker exits between launch
    // and receipt, leave a disabled record requiring explicit acknowledgement.
    const reserved: TriggerRecord = {
      ...next,
      enabled: false,
      last: { at, state: 'reserved', message: '启动结果待确认，请在任务执行中核对' },
    }
    try {
      if (!(await this.update(record, reserved))) return
      let last: Result
      try {
        const runId = await this.options.launch(record, baseline)
        last = { at, state: 'started', runId, message: '任务已启动' }
      } catch (error) {
        last = { at, state: 'error', message: message(error) }
      }
      await this.update(reserved, { ...next, revision: reserved.revision + 1, last })
    } finally {
      this.launching = undefined
    }
  }
}
