import { useEffect, useState } from 'react'
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react'
import type { StatisticsData } from '../statistics'
import { duration, icons, message } from './common'
import './statistics.css'

const groups = [
  ['completed', '已完成', 'accent'],
  ['running', '执行中', 'blue'],
  ['waiting', '等待处理', 'orange'],
  ['paused', '已暂停', 'purple'],
  ['failed', '异常', 'red'],
  ['stopped', '已停止', 'muted'],
] as const

function time(ms: number) {
  return ms < 1000 ? Math.round(ms) + ' ms' : duration(ms)
}

export function Statistics({ revision }: { revision: string }) {
  const [flowId, select] = useState('')
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{ id: string; data: StatisticsData }>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fail('')
    orca.plugin.request('statistics', flowId ? { flowId } : {}, { signal }).then(
      (data) => {
        if (!signal.aborted) setResult({ id: flowId, data })
      },
      (e) => {
        if (!signal.aborted) fail(message(e))
      },
    )
    return () => controller.abort()
  }, [revision, flowId, attempt])
  const options = result?.data.flows ?? []
  const names = new Map<string, number>()
  for (const flow of options) names.set(flow.name, (names.get(flow.name) ?? 0) + 1)
  const data = result?.id === flowId ? result.data : undefined
  return (
    <section className="statistics" aria-label="流程执行统计">
      <div className="row">
        <h3>执行统计</h3>
        <div className="spacer" />
        <select aria-label="统计流程" value={flowId} onChange={(e) => select(e.target.value)}>
          <option value="">全部流程</option>
          {flowId && !options.some((f) => f.id === flowId) && (
            <option value={flowId}>已无记录的流程</option>
          )}
          {options.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
              {names.get(f.name)! > 1 ? ' · ' + f.id : ''} · {f.count} 次
            </option>
          ))}
        </select>
        <button
          className="icon"
          aria-label="刷新统计"
          title="刷新统计"
          onClick={() => retry(attempt + 1)}
        >
          <RefreshCw />
        </button>
      </div>
      {data && data.flowCount > options.length && (
        <small>筛选列出最近 {options.length} 个有记录的流程，全部流程统计包含完整历史。</small>
      )}
      {error ? (
        <div className="notice" role="alert">
          {error} <button onClick={() => retry(attempt + 1)}>重试</button>
        </div>
      ) : !data ? (
        <div className="empty" role="status">
          读取统计中…
        </div>
      ) : data.total === 0 ? (
        <div className="empty">
          <ChartNoAxesCombined />
          {flowId ? '该流程暂无执行记录。' : '暂无执行记录，启动任务后可在这里查看统计。'}
        </div>
      ) : (
        <Report data={data} single={!!flowId} />
      )}
    </section>
  )
}

function Report({ data, single }: { data: StatisticsData; single: boolean }) {
  const { states, total, timing, nodes } = data
  return (
    <>
      <div className="stat-summary">
        <section>
          <div className="row">
            <h4>任务分布</h4>
            <small>共 {total} 次</small>
          </div>
          <div className="stat-meter" aria-hidden>
            {groups.map(([key, , color]) => (
              <span key={key} style={{ flex: states[key], background: 'var(--' + color + ')' }} />
            ))}
          </div>
          <div className="stat-states">
            {groups.map(([key, title, color]) => (
              <div key={key}>
                <span style={{ background: 'var(--' + color + ')' }} />
                {title}
                <strong>{states[key]}</strong>
              </div>
            ))}
          </div>
          <p>
            自动返工 <b>{data.reworks}</b> 次　人工退回 <b>{data.rejected}</b> 次
          </p>
        </section>
        <section>
          <div className="row">
            <h4>任务耗时</h4>
            <small>已结束 {timing.count} 次</small>
          </div>
          {timing.count ? (
            <dl>
              {(
                [
                  ['累计', timing.totalMs],
                  ['平均', timing.totalMs / timing.count],
                  ['中位数', timing.medianMs],
                  ['最长', timing.maxMs],
                ] as const
              ).map(([label, ms]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{time(ms)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>任务完成或停止后显示耗时。</p>
          )}
        </section>
      </div>
      <section className="stat-nodes">
        <div className="row">
          <h4>节点耗时</h4>
          <small>{single ? '按节点' : '按节点类型'} · 累计耗时从高到低</small>
        </div>
        {nodes.length ? (
          <ol>
            {nodes.map((row, i) => {
              const Icon = icons[row.kind]
              const share = data.nodeMs ? (row.totalMs / data.nodeMs) * 100 : 0
              return (
                <li key={i}>
                  <div className="row">
                    <span className={'tile ' + row.kind}>
                      <Icon size={15} />
                    </span>
                    <strong>{row.name}</strong>
                    <div className="spacer" />
                    <span className="mono">{time(row.totalMs)}</span>
                  </div>
                  <div className="stat-meter" aria-hidden>
                    <span style={{ width: share + '%' }} />
                  </div>
                  <small>
                    {row.count} 轮 · 平均 {time(row.totalMs / row.count)} · 占比 {share.toFixed(1)}%
                  </small>
                </li>
              )
            })}
          </ol>
        ) : (
          <p>暂无可统计的节点轮次。</p>
        )}
        {data.nodeCount > nodes.length && (
          <small>
            共 {data.nodeCount} 个节点，展示累计耗时最长的 {nodes.length} 个。
          </small>
        )}
      </section>
      <details>
        <summary>统计范围与耗时口径</summary>
        <p>按保留的任务快照合并同一流程的各版本。等待处理包含人工确认和会话授权、追问。</p>
        <p>任务耗时从开始算至完成或停止，包含等待与暂停，多任务同时运行时分别累计。</p>
        <p>
          节点耗时统计已结束的轮次，包含人工等待，排除开始、结束、子流程进出和已取消的节点。并行审查按整轮计时。断点继承的轮次与退回次数不重复计入。
        </p>
      </details>
    </>
  )
}
