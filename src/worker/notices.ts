import type { OrcaWorkerApi } from 'orca/worker'
import { attentionFor, notificationKinds, notificationTitles, type NotificationKind } from '../attention'
import type { Run } from '../protocol'

type Notice = { kinds: NotificationKind[]; body: string }

// Notifications are advisory. A muted desktop or a failed host call cannot block the driver.
export class Notices {
  enabled = true
  kinds: NotificationKind[] = [...notificationKinds]
  private last = new Map<string, string>()
  private displayed = -1
  private queue = new Map<string, Notice>()
  private timer?: ReturnType<typeof setTimeout>
  constructor(
    private orca: OrcaWorkerApi,
    private lifetime: AbortSignal,
  ) {
    lifetime.addEventListener(
      'abort',
      () => {
        clearTimeout(this.timer)
        this.queue.clear()
      },
      { once: true },
    )
  }

  forget(id: string) {
    this.last.delete(id)
    this.queue.delete(id)
  }

  configure(enabled: boolean, kinds = this.kinds) {
    this.enabled = enabled
    this.kinds = kinds
    for (const [id, item] of this.queue) {
      item.kinds = item.kinds.filter((k) => kinds.includes(k))
      if (!enabled || !item.kinds.length) this.queue.delete(id)
    }
  }

  count(count: number) {
    if (this.displayed === count) return
    this.displayed = count
    void this.orca.host
      .call('statusBar.update', {
        id: 'pending',
        text: 'Flow · ' + count + ' 待处理',
        tone: 'warning',
        visible: count > 0,
        tooltip: '打开 Orca Flow 的「任务执行」查看待处理任务',
      })
      .catch(() => {
        this.displayed = -1
      })
  }

  update(run: Run, count: number) {
    this.count(count)
    const attention = attentionFor(run)
    const kind = run.status === 'completed' ? 'completed' : attention?.kind
    if (!kind) return this.forget(run.id)
    const key = JSON.stringify([kind, run.steps.length, run.blocked])
    if (this.last.get(run.id) === key) return
    this.last.set(run.id, key)
    this.queue.delete(run.id)
    if (!this.enabled || this.lifetime.aborted) return
    const kinds: NotificationKind[] = attention?.alsoQuestion ? [kind, 'question'] : [kind]
    const selected = kinds.filter((k) => this.kinds.includes(k))
    if (!selected.length) return
    this.queue.set(run.id, {
      kinds: selected,
      body: (run.tree.project + ' / ' + run.tree.name + ' · ' + run.flow.name).slice(0, 200),
    })
    // Bound latency even if tasks keep arriving. A resolved item disappears before delivery.
    this.timer ??= setTimeout(() => this.flush(), 300)
  }

  private flush() {
    this.timer = undefined
    const items = Array.from(this.queue.values())
    this.queue.clear()
    if (!items.length) return
    const counts = new Map<NotificationKind, number>()
    for (const item of items) for (const k of item.kinds) counts.set(k, (counts.get(k) ?? 0) + 1)
    const one = items.length === 1 && counts.size === 1
    const title = one ? notificationTitles[items[0].kinds[0]] : items.length + ' 项任务有更新'
    const body = one
      ? items[0].body
      : Array.from(counts, ([k, count]) => notificationTitles[k] + ' ' + count).join(' · ')
    void this.orca.host
      .call('notifications.show', { title: 'Orca Flow · ' + title, body })
      .then(({ delivered }) => {
        if (!delivered) this.orca.log('桌面通知未送达，请检查 Orca 和系统通知设置。')
      })
      .catch(() => this.orca.log('发送桌面通知失败。'))
  }
}
