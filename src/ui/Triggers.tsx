import { useEffect, useState } from 'react'
import { ArrowRight, CalendarClock, GitBranch, Pause, Play, RefreshCw, Trash2 } from 'lucide-react'
import type { TriggerControl, TriggerRecord, TriggerSpec } from '../triggers'
import { Dialog, message } from './common'
import './triggers.css'

function localTime(at: number) {
  if (!Number.isFinite(at)) return ''
  const date = new Date(at)
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
const display = (at: number) => localTime(at).replace('T', ' ')

export function TriggerFields({
  value,
  onChange,
}: {
  value?: TriggerSpec
  onChange: (spec?: TriggerSpec) => void
}) {
  function choose(kind: string) {
    const clean = value?.clean ?? true
    if (kind === 'once') onChange({ kind, at: Math.ceil(Date.now() / 60_000) * 60_000 + 600_000, clean })
    else if (kind === 'daily') onChange({ kind, time: '09:00', clean })
    else if (kind === 'head') onChange({ kind, clean })
    else onChange()
  }
  return (
    <>
      <label>
        触发方式
        <select
          aria-label="触发方式"
          value={value?.kind ?? 'immediate'}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="immediate">立即执行</option>
          <option value="once">指定时间执行一次</option>
          <option value="daily">每天定时执行</option>
          <option value="head">Git HEAD 变化时执行</option>
        </select>
      </label>
      {value?.kind === 'once' && (
        <label>
          单次执行时间
          <input
            type="datetime-local"
            required
            value={localTime(value.at)}
            onChange={(e) => onChange({ ...value, at: new Date(e.target.value).getTime() })}
          />
        </label>
      )}
      {value?.kind === 'daily' && (
        <label>
          每天执行时间
          <input
            type="time"
            required
            value={value.time}
            onChange={(e) => onChange({ ...value, time: e.target.value })}
          />
        </label>
      )}
      {value && (
        <>
          <small>
            {value.kind === 'head'
              ? '约每分钟检查一次所选分支，只处理最新的 HEAD。'
              : '按本机时间执行。错过 5 分钟将跳过本次。'}
            请保持 Orca Flow 面板已加载。目录被占用时跳过本次，流程或分支变化后需重新核对。
          </small>
          <label className="consent">
            <input
              type="checkbox"
              checked={value.clean}
              onChange={(e) => onChange({ ...value, clean: e.target.checked })}
            />
            仅在工作区干净时执行
          </label>
        </>
      )}
    </>
  )
}

function timing(spec: TriggerSpec) {
  if (spec.kind === 'head') return 'Git HEAD 变化'
  if (spec.kind === 'daily') return '每天 ' + spec.time
  return '单次 · ' + display(spec.at)
}

export function Triggers({ revision, open }: { revision: string; open: (runId: string) => void }) {
  const [rows, update] = useState<TriggerRecord[]>()
  const [refresh, reload] = useState(0)
  const [loadError, unavailable] = useState('')
  const [error, fail] = useState('')
  const [busy, pending] = useState(false)
  const [deleting, ask] = useState<TriggerRecord>()
  useEffect(() => {
    const listener = orca.plugin.on('changed', ({ id }) => {
      if (id === 'triggers') reload((n) => n + 1)
    })
    return () => listener.dispose()
  }, [])
  useEffect(() => {
    let mounted = true
    orca.plugin.request('triggers').then(
      (data) => {
        if (mounted) {
          unavailable('')
          update(data)
        }
      },
      (e) => {
        if (mounted) unavailable(message(e))
      },
    )
    return () => {
      mounted = false
    }
  }, [revision, refresh])

  async function control({ id, revision }: TriggerRecord, action: TriggerControl['action']) {
    if (busy) return
    pending(true)
    fail('')
    try {
      await orca.plugin.request('triggerControl', { id, revision, action })
    } catch (e) {
      fail(message(e))
    } finally {
      ask(undefined)
      pending(false)
      reload((n) => n + 1)
    }
  }
  return (
    <>
      <div className="hint">
        <CalendarClock />
        <span>在「新建任务」中选择触发方式。保持面板已加载，暂停期间错过的触发不补跑。</span>
        <div className="spacer" />
        <button
          className="icon"
          aria-label="刷新触发器"
          onClick={() => {
            fail('')
            reload((n) => n + 1)
          }}
        >
          <RefreshCw />
        </button>
      </div>
      {(loadError || error) && (
        <div className="notice" role="alert">
          {loadError || error}
        </div>
      )}
      {!loadError && !rows?.length && (
        <div className="empty">
          <CalendarClock />
          {rows ? '暂无触发器' : '正在读取触发器…'}
        </div>
      )}
      <div className="cards">
        {rows?.map((row) => {
          const { tree, last, enabled, spec, nextAt, launching } = row
          const ended = !enabled && spec.kind === 'once' && (!!last || spec.at <= Date.now())
          return (
            <article className="card trigger-card" key={row.id}>
              <div className="cardbody">
                <div className="row">
                  <h3>{timing(spec)}</h3>
                  <div className="spacer" />
                  <strong className={enabled ? 'active' : 'muted'}>
                    {launching ? '启动中' : enabled ? '已启用' : ended ? '已结束' : '已暂停'}
                  </strong>
                </div>
                <div>
                  <strong>
                    {row.flowName || row.flowId} · v{row.version}
                  </strong>
                  <small>
                    <GitBranch size={13} />
                    {tree.project} / {tree.name} · {tree.branch || '游离 HEAD'}
                  </small>
                  <small>{tree.path}</small>
                </div>
                <details>
                  <summary>
                    {row.requirement.slice(0, 60)}
                    {row.requirement.length > 60 ? '…' : ''}
                  </summary>
                  <pre>{row.requirement}</pre>
                </details>
                <small>
                  {spec.clean ? '仅限干净工作区' : '允许已有变更'}
                  {row.commandsConfirmed && ' · 已授权本地命令'}
                </small>
                {enabled && (
                  <div>
                    {nextAt ? '下次执行 · ' + display(nextAt) : '观察 HEAD · ' + row.head?.slice(0, 10)}
                  </div>
                )}
                {last && !launching && (
                  <small className={last.state === 'started' ? '' : 'attention'}>
                    {display(last.at)} · {last.message}
                  </small>
                )}
              </div>
              <footer>
                {!ended && !launching && (
                  <button
                    className="quiet"
                    disabled={busy}
                    onClick={() => void control(row, enabled ? 'pause' : 'resume')}
                  >
                    {enabled ? <Pause /> : <Play />}
                    {enabled ? '暂停' : '启用'}
                  </button>
                )}
                <button
                  className="icon danger-text"
                  disabled={busy || launching}
                  title="删除触发器"
                  onClick={() => ask(row)}
                >
                  <Trash2 />
                </button>
                <div className="spacer" />
                {last?.runId && (
                  <button className="accent" onClick={() => open(last.runId!)}>
                    查看任务 <ArrowRight />
                  </button>
                )}
              </footer>
            </article>
          )
        })}
      </div>
      {deleting && (
        <Dialog title="删除触发器？" onClose={() => ask(undefined)} busy={busy}>
          <p>
            将移除「{deleting.flowName || deleting.flowId}」的{timing(deleting.spec)}
            触发器，已有任务会保留。
          </p>
          <footer>
            <button disabled={busy} onClick={() => ask(undefined)}>
              取消
            </button>
            <button className="danger" disabled={busy} onClick={() => void control(deleting, 'remove')}>
              确认删除
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
