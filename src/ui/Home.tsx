import { useState } from 'react'
import {
  ArrowRight,
  ChartColumn,
  CalendarClock,
  Bell,
  BellOff,
  SlidersHorizontal,
  Copy,
  GitBranch,
  History,
  LayoutGrid,
  PencilLine,
  Play,
  Plus,
  Search,
  SquareArrowOutUpRight,
  Trash2,
  Download,
  FileUp,
  CirclePlay,
} from 'lucide-react'
import { blankFlow, outlets, target, type Workflow, type FlowNode } from '../flow'
import { flowProblems } from '../subflows'
import { Statistics } from './Statistics'
import { Triggers } from './Triggers'
import type { TransferRequest } from './Transfer'
import { finished, needsAttention, type Library, type Summary } from '../protocol'
import { Badge, Brand, Dialog, Elapsed, icons, message } from './common'
import { notificationKinds, notificationTitles, type NotificationKind } from '../attention'
import './attention.css'

function Diagram({ flow }: { flow: Workflow }) {
  const nodes: FlowNode[] = []
  let current: FlowNode | undefined = flow.nodes.find((n) => n.kind === 'start')
  while (current && nodes.length < 5 && !nodes.includes(current)) {
    nodes.push(current)
    if (current.kind === 'end') break
    const next = target(flow, current.id, outlets[current.kind][0])
    current = flow.nodes.find((n) => n.id === next)
  }
  if (!nodes.length) nodes.push(...flow.nodes.slice(0, 5))
  const back = flow.edges.find((e) => e.port === 'rework')
  const a = nodes.findIndex((n) => n.id === back?.target),
    b = nodes.findIndex((n) => n.id === back?.source)
  return (
    <div className="diagram" aria-hidden>
      <div className="chain">
        {nodes.map((node, i) => {
          const Icon = icons[node.kind]
          return (
            <span key={node.id} className="mini">
              {i > 0 && <ArrowRight size={15} />}
              <span className={'tile ' + node.kind}>
                <Icon size={17} />
              </span>
            </span>
          )
        })}
        {a >= 0 && b > a && <div className="loop" style={{ left: 16 + a * 54, width: (b - a) * 54 }} />}
        {flow.nodes.length > nodes.length && <small>+{flow.nodes.length - nodes.length}</small>}
      </div>
    </div>
  )
}

export type Tab = 'templates' | 'runs' | 'statistics' | 'triggers'
type Props = {
  data: Library
  tab: Tab
  switchTab: (tab: Tab) => void
  edit: (flow: Workflow) => void
  launch: (id?: string) => void
  open: (id: string) => void
  copy: (flow: Workflow) => void
  remove: (flow: Workflow) => Promise<void>
  refresh: () => void
  transfer: (request: TransferRequest) => void
  demo: () => void
}
export function Home({
  data,
  tab,
  switchTab,
  edit,
  launch,
  open,
  copy,
  remove,
  refresh,
  transfer,
  demo,
}: Props) {
  const [query, search] = useState('')
  const [deleting, setDeleting] = useState<Workflow>()
  const pending = data.runs.filter(needsAttention).length
  const revision = data.runs.map((r) => r.id + ':' + r.revision).join(',')
  const flows = data.flows.filter((f) =>
    (f.name + ' ' + f.description).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <main className="home">
      <header className="top">
        <Brand />
        <div className="spacer" />
        <button className="primary" onClick={() => launch()} disabled={!data.flows.length}>
          <Play />
          新建任务
        </button>
      </header>
      <nav className="tabs">
        <button aria-current={tab === 'templates'} onClick={() => switchTab('templates')}>
          <LayoutGrid />
          流程模板 <small>{data.flows.length}</small>
        </button>
        <button aria-current={tab === 'runs'} onClick={() => switchTab('runs')}>
          <History />
          任务执行 <small>{data.runs.length}</small>
          {!!pending && <small className="attention">{pending} 待处理</small>}
        </button>
        <button aria-current={tab === 'triggers'} onClick={() => switchTab('triggers')}>
          <CalendarClock />
          触发器
        </button>
        <button aria-current={tab === 'statistics'} onClick={() => switchTab('statistics')}>
          <ChartColumn />
          统计
        </button>
      </nav>
      <section key={tab} className="library scroll">
        {tab === 'templates' && document.body.hasAttribute('data-panel') && (
          <div className="hint">
            <SquareArrowOutUpRight />
            在标签栏点「＋」选择 Orca Flow，可打开独立画布。
          </div>
        )}
        {tab === 'statistics' ? (
          <Statistics revision={revision} />
        ) : tab === 'triggers' ? (
          <Triggers revision={revision} open={open} />
        ) : tab === 'runs' ? (
          <RunList data={data} open={open} refresh={refresh} />
        ) : (
          <>
            {!data.runs.length && (
              <section className="demo-intro">
                <div>
                  <h3>第一次使用 Orca Flow？</h3>
                  <p>跟着示例完成一次开发、审查返工和人工验收。无需配置 Codex，不会修改文件。</p>
                </div>
                <button className="accent" onClick={demo}>
                  <CirclePlay />
                  体验示例
                </button>
              </section>
            )}
            <div className="row searchrow template-tools">
              <label className="search">
                <Search size={16} />
                <input placeholder="搜索流程" value={query} onChange={(e) => search(e.target.value)} />
              </label>
              {!!data.runs.length && (
                <button className="quiet" onClick={demo}>
                  <CirclePlay />
                  体验示例
                </button>
              )}
              <button onClick={() => transfer({ text: '' })}>
                <FileUp />
                导入流程
              </button>
              <button onClick={() => edit(blankFlow())}>
                <Plus />
                新建流程
              </button>
            </div>
            <div className="cards">
              {flows.map((f) => {
                const error = flowProblems(f, data.flows)[0]
                return (
                  <article className="card" key={f.id}>
                    <button className="preview" onClick={() => edit(f)} aria-label={'编辑 ' + f.name}>
                      <Diagram flow={f} />
                    </button>
                    <div className="cardbody">
                      <div className="row">
                        <h3>{f.name}</h3>
                        <small className="mono">v{f.version}</small>
                      </div>
                      <p>{f.description || '自定义流程'}</p>
                      <small>
                        <GitBranch size={13} /> {f.nodes.length} 个节点 · {error ? '草稿' : '可执行'}
                      </small>
                    </div>
                    <footer>
                      <button className="quiet" onClick={() => edit(f)}>
                        <PencilLine />
                        编辑
                      </button>
                      <button className="icon" title="复制流程" onClick={() => copy(f)}>
                        <Copy />
                      </button>
                      <button
                        className="icon"
                        title={error ? '请先完善草稿再导出' : '导出流程'}
                        disabled={!!error}
                        onClick={() => transfer({ flow: f })}
                      >
                        <Download />
                      </button>
                      <button
                        className="icon danger-text"
                        title="删除流程"
                        onClick={() => setDeleting(f)}
                      >
                        <Trash2 />
                      </button>
                      <div className="spacer" />
                      <button
                        className="accent"
                        title={error}
                        disabled={!!error}
                        onClick={() => launch(f.id)}
                      >
                        <Play />
                        执行
                      </button>
                    </footer>
                  </article>
                )
              })}
            </div>
            {!flows.length && (
              <div className="empty">
                <Search />
                {data.flows.length ? '没有匹配的流程' : '点击「新建流程」开始编排。'}
              </div>
            )}
          </>
        )}
      </section>
      {deleting && (
        <Dialog title="删除流程" onClose={() => setDeleting(undefined)}>
          <p>删除「{deleting.name}」？已启动的任务不受影响。</p>
          <footer>
            <button onClick={() => setDeleting(undefined)}>取消</button>
            <button
              className="danger"
              onClick={() => {
                void remove(deleting)
                setDeleting(undefined)
              }}
            >
              确认删除
            </button>
          </footer>
        </Dialog>
      )}
    </main>
  )
}

const actions = {
  permission: '查看会话',
  question: '查看追问',
  review: '核对审查',
  approval: '去确认',
  acceptance: '去验收',
  failed: '处理异常',
  paused: '查看进度',
}

function RunList({ data, open, refresh }: Pick<Props, 'data' | 'open' | 'refresh'>) {
  const [filter, setFilter] = useState('全部')
  const [query, search] = useState('')
  const [deleting, ask] = useState<Summary>()
  const [selection, edit] = useState<NotificationKind[]>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const groups = [
    ['全部', data.runs],
    ['执行中', data.runs.filter((r) => !finished(r.status) && !needsAttention(r))],
    ['待处理', data.runs.filter(needsAttention)],
    ['已完成', data.runs.filter((r) => r.status === 'completed')],
    ['已停止', data.runs.filter((r) => r.status === 'stopped')],
  ] as const
  const rows = groups
    .find(([key]) => key === filter)![1]
    .filter((r) =>
      [
        r.title,
        r.flowName,
        r.workspace,
        r.nodeName,
        r.attention?.reason,
        r.attention && notificationTitles[r.attention.kind],
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
  const sections =
    filter === '待处理' && rows.every((r) => r.attention)
      ? notificationKinds
          .map((kind) => ({
            title: notificationTitles[kind],
            items: rows.filter((r) => r.attention?.kind === kind),
          }))
          .filter((s) => s.items.length)
      : [{ title: '', items: rows }]
  async function change(action?: Summary | 'preferences') {
    if (busy) return
    fail('')
    setBusy(true)
    try {
      if (action === 'preferences') {
        if (!selection) return
        await orca.plugin.request('notifications', { kinds: selection })
        edit(undefined)
      } else if (action) await orca.plugin.request('removeRun', { id: action.id })
      else await orca.plugin.request('notifications', { enabled: !data.notifications })
      refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
      ask(undefined)
    }
  }
  return (
    <>
      {data.unreadable > 0 && (
        <p className="notice">有 {data.unreadable} 条记录无法读取，已保留原数据。详情见插件日志。</p>
      )}
      <div className="row searchrow run-tools">
        <label className="search">
          <Search size={16} />
          <input
            placeholder="搜索任务、流程或工作区"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button
          aria-pressed={data.notifications}
          title={data.notifications ? '关闭桌面通知' : '开启桌面通知'}
          disabled={busy}
          onClick={() => void change()}
        >
          {data.notifications ? <Bell /> : <BellOff />}桌面通知{data.notifications ? '开' : '关'}
        </button>
        <button
          title="通知偏好"
          aria-label="通知偏好"
          className="icon"
          disabled={busy}
          onClick={() => {
            fail('')
            edit(data.notificationKinds ?? [...notificationKinds])
          }}
        >
          <SlidersHorizontal />
        </button>
      </div>
      <div className="run-filters">
        {groups.map(([key, list]) => (
          <button
            key={key}
            className={filter === key ? 'accent' : 'quiet'}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {key} {list.length}
          </button>
        ))}
      </div>
      {error && !selection && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {sections.map(({ title, items }) => (
        <section key={title}>
          {title && (
            <h4 className="attention-heading">
              {title} <small>{items.length}</small>
            </h4>
          )}
          {items.map((r) => (
            <div className="record-wrap" key={r.id}>
              <button className="record" onClick={() => open(r.id)}>
                <div className="stack">
                  <strong>{r.title}</strong>
                  <small>
                    {r.workspace} · {r.flowName}
                  </small>
                  <small>
                    {r.nodeName} · 第 {r.attempt} 轮 · {new Date(r.createdAt).toLocaleString()}
                  </small>
                  {r.attention ? (
                    <small className="attention run-reason">{r.attention.reason}</small>
                  ) : (
                    r.blocked && <small className="attention">{r.blocked}</small>
                  )}
                </div>
                <div className="record-meta">
                  <Badge status={r.status} />
                  <Elapsed steps={[{ startedAt: r.createdAt, finishedAt: r.finishedAt }]} />
                </div>
                {r.attention ? (
                  <span className="run-action">
                    {actions[r.attention.kind]} <ArrowRight size={13} />
                  </span>
                ) : (
                  <ArrowRight />
                )}
              </button>
              {finished(r.status) && (
                <button className="icon danger-text" title="删除任务记录" onClick={() => ask(r)}>
                  <Trash2 />
                </button>
              )}
            </div>
          ))}
        </section>
      ))}
      {!rows.length && (
        <div className="empty">
          <History />
          {data.runs.length ? '没有匹配的任务' : '暂无任务，选择流程后即可开始执行。'}
        </div>
      )}
      {selection && (
        <Dialog
          title="通知偏好"
          busy={busy}
          onClose={() => {
            edit(undefined)
            fail('')
          }}
        >
          <p>选择需要桌面提醒的事件。关闭通知后，状态栏仍会显示待处理数量。</p>
          {!data.notifications && <small>桌面通知已关闭。重新开启后将使用这些偏好。</small>}
          <div className="run-filters">
            <button disabled={busy} onClick={() => edit([...notificationKinds])}>
              全部通知
            </button>
            <button
              disabled={busy}
              onClick={() => edit(notificationKinds.filter((k) => k !== 'completed'))}
            >
              仅需介入时
            </button>
          </div>
          <div className="notice-selection">
            {notificationKinds.map((kind) => (
              <label className="consent" key={kind}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selection.includes(kind)}
                  onChange={(e) =>
                    edit(e.target.checked ? [...selection, kind] : selection.filter((k) => k !== kind))
                  }
                />
                {notificationTitles[kind]}
              </label>
            ))}
          </div>
          {!selection.length && (
            <small className="attention">请至少选择一项。要全部静音，可关闭桌面通知。</small>
          )}
          {error && (
            <div role="alert" className="notice">
              {error}
            </div>
          )}
          <footer>
            <button
              disabled={busy}
              onClick={() => {
                edit(undefined)
                fail('')
              }}
            >
              取消
            </button>
            <button
              className="primary"
              disabled={busy || !selection.length}
              onClick={() => void change('preferences')}
            >
              保存偏好
            </button>
          </footer>
        </Dialog>
      )}
      {deleting && (
        <Dialog title="删除任务记录？" onClose={() => ask(undefined)} busy={busy}>
          <p>将删除「{deleting.title}」的执行记录和变更预览。工作目录及 Orca 会话会保留。</p>
          <footer>
            <button disabled={busy} onClick={() => ask(undefined)}>
              取消
            </button>
            <button className="danger" disabled={busy} onClick={() => void change(deleting)}>
              确认删除
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
