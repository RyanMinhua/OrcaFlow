import type { OrcaWorkerApi } from 'orca/worker'
import type { Run } from '../protocol'

function notice(run: Run) {
  if (run.status === 'failed') return '执行异常'
  if (run.status === 'completed') return '任务已完成'
  if (run.status === 'waiting') return '等待人工确认'
  if (run.status === 'paused') return '任务已暂停'
  if (run.blocked && ['running', 'pausing', 'stopping'].includes(run.status)) return run.blocked
}

// Notifications are advisory. A muted desktop or a failed host call cannot block the driver.
export class Notices {
  enabled = true
  private last = new Map<string, string>()
  private displayed = -1
  constructor(private orca: OrcaWorkerApi) {}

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
    const title = notice(run)
    if (!title) {
      this.last.delete(run.id)
      return
    }
    const key = title + run.steps.length
    if (this.last.get(run.id) === key) return
    if (run.status === 'completed') this.last.delete(run.id)
    else this.last.set(run.id, key)
    if (!this.enabled) return
    void this.orca.host
      .call('notifications.show', {
        title: 'Orca Flow · ' + title,
        body: (run.tree.project + ' / ' + run.tree.name + ' · ' + run.flow.name).slice(0, 200),
      })
      .then(({ delivered }) => {
        if (!delivered) this.orca.log('桌面通知未送达，请检查 Orca 和系统通知设置。')
      })
      .catch(() => this.orca.log('发送桌面通知失败。'))
  }
}
