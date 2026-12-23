import { useEffect, useRef, useState, useMemo, type ReactNode } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock3,
  ListTree,
  PanelRight,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  X,
  Check,
} from 'lucide-react'
import { target, isCommand, labels, type FlowNode } from '../flow'
import { Delivery, CopySession } from './Delivery'
import { commandResult } from '../delivery'
import type { ChangeSet, FileChange } from '../changes'
import { effectiveVerdict, readReport } from '../review'
import { describe } from '../conditions'
import { finished, type Action, type Run, type Execution, type Control } from '../protocol'
import { Canvas, arrange } from './Canvas'
import { Badge, Dialog, Elapsed, message } from './common'

function Output({ text, merged = false }: { text: string; merged?: boolean }) {
  const report = readReport(text)
  if (!report) return <pre>{text}</pre>
  return (
    <div className="review-result">
      <strong>审查摘要</strong>
      <p>{report.summary}</p>
      {report.issues.map((issue, i) => (
        <article key={i}>
          <small>
            {issue.severity} · {issue.file}
            {issue.line ? ':' + issue.line : ''}
            {merged && issue.reviewers?.length ? ' · ' + issue.reviewers.join('、') : ''}
          </small>
          <p>{issue.description}</p>
          <p>建议：{issue.suggestion}</p>
        </article>
      ))}
      <details>
        <summary>查看原始输出</summary>
        <pre>{text}</pre>
      </details>
    </div>
  )
}

function ReviewerDetails({
  step,
  node,
  tab,
}: {
  step: Execution
  node: FlowNode
  tab: '输出' | '输入' | '会话'
}) {
  const reviews = step.reviewers
  if (!reviews || node.kind !== 'review') return null
  return (
    <section className="reviewers">
      <h4>
        独立审查 · {reviews.filter((r) => r.finishedAt && !r.error).length} / {reviews.length}
      </h4>
      {reviews.map((r) => {
        const report = readReport(r.output)
        let state = '执行中'
        if (r.error) state = '异常'
        else if (r.finishedAt)
          state = report
            ? { pass: '通过', manual: '需人工判断', changes_requested: '需返工' }[
                effectiveVerdict(report, node.threshold)
              ]
            : '待核对'
        else if (step.status === 'cancelled') state = '已取消'
        else if (step.status === 'failed') state = '待重试'
        else if (r.blocked) state = r.blocked
        return (
          <details
            className="reviewer"
            key={r.name}
            open={tab === '会话' && (!!r.blocked || !reviews.some((v) => v.blocked))}
          >
            <summary>
              {r.name} · {state}
            </summary>
            <Elapsed steps={[{ startedAt: r.startedAt, finishedAt: r.finishedAt ?? step.finishedAt }]} />
            {r.error && <p className="attention">{r.error}</p>}
            {tab === '会话' && (
              <>
                <small>Orca 会话 ID</small>
                {r.sessionId ? <CopySession id={r.sessionId} /> : <pre>尚未创建</pre>}
              </>
            )}
            {r.turns.map((t, i) => (
              <div key={i}>
                {tab === '会话' ? (
                  <>
                    <small>请求 {i + 1}</small>
                    <pre>{t.requestId || '暂无回执'}</pre>
                  </>
                ) : (
                  <>
                    {r.turns.length > 1 && <small>{i ? '格式修正' : '首次请求'}</small>}
                    {tab === '输入' ? (
                      <pre>{t.input}</pre>
                    ) : t.output ? (
                      <Output text={t.output} />
                    ) : (
                      <small>暂无回复</small>
                    )}
                  </>
                )}
              </div>
            ))}
          </details>
        )
      })}
    </section>
  )
}

export function Monitor({
  run,
  back,
  control: sendControl,
  guide,
  restart,
}: {
  run: Run
  back: () => void
  control: (input: Control) => Promise<void>
  guide?: ReactNode
  restart?: (index: number) => void
}) {
  const [selected, select] = useState<string[]>([])
  const [tab, showTab] = useState<'输出' | '输入' | '会话' | '变更' | '配置'>('输出')
  const [drawer, show] = useState(false)
  const [logs, expand] = useState(!guide)
  const [round, choose] = useState(0)
  const [feedback, type] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, ask] = useState<'stop' | 'release' | 'retry'>()
  const log = useRef<HTMLDivElement>(null)
  const { status, steps, current } = run
  // A run's graph is frozen. Expanded children need their own space on the canvas.
  const flow = useMemo(
    () => (run.flow.nodes.some((n) => n.kind === 'subflow') ? arrange(run.flow) : run.flow),
    [run.id],
  )
  const node = flow.nodes.find((n) => n.id === current)!
  const viewing = flow.nodes.find((n) => n.id === selected.at(-1)) ?? node
  const rounds = steps.filter((s) => s.nodeId === viewing.id)
  const step = rounds.find((s) => s.attempt === round) ?? rounds.at(-1)
  const last = steps.at(-1)
  const canReject = target(flow, current, node.kind === 'review' ? 'rework' : 'reject')
  const release = status === 'failed' || status === 'stopping'
  const pendingReviews = last?.reviewers?.filter((r) => !r.finishedAt || r.error)
  const retryRead =
    !run.gate &&
    !!last &&
    !last.finishedAt &&
    (pendingReviews?.length
      ? pendingReviews.every((r) => !!r.turns.at(-1)?.requestId)
      : !!last.turns.at(-1)?.requestId)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [run.events.length, logs])
  const canReport = status === 'waiting' || finished(status)
  const reportOpen = canReport && !selected.length
  const detail = useRef<HTMLElement>(null)
  function follow() {
    select([])
    choose(0)
    show(true)
    showTab(run.blocked ? '会话' : '输出')
    if (detail.current) detail.current.scrollTop = 0
  }
  function inspect(record: Execution) {
    select([record.nodeId])
    choose(record.attempt)
    showTab('输出')
    show(true)
  }
  useEffect(() => {
    if (canReport || status === 'failed' || status === 'paused' || run.blocked) follow()
  }, [status, run.blocked, current])
  useEffect(() => {
    // A decision in another frame must not carry this draft into a later gate.
    type('')
  }, [current, steps.length])
  useEffect(() => {
    if (detail.current) detail.current.scrollTop = 0
  }, [viewing.id, reportOpen, round])
  const decision = status === 'waiting' && (
    <section className="gate">
      {guide && <Changes demo changes={steps.findLast((s) => s.changes?.files.length)?.changes} />}
      <label>
        补充意见
        <textarea
          rows={2}
          placeholder="可选，将发给下一节点"
          maxLength={4000}
          value={feedback}
          onChange={(e) => type(e.target.value)}
        />
      </label>
      <div className="row">
        {canReject && (
          <button disabled={busy} onClick={() => void control('reject')}>
            <RotateCcw />
            {node.kind === 'review' ? '再返工一次' : '退回修改'}
          </button>
        )}
        <button className="primary" disabled={busy} onClick={() => void control('approve')}>
          <Check />
          {node.kind === 'review' ? '人工接受' : '同意继续'}
        </button>
      </div>
    </section>
  )
  async function control(action: Action) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      await sendControl({ id: run.id, revision: run.revision, action, feedback })
      if (action === 'approve' || action === 'reject') {
        type('')
        select([])
        show(false)
        showTab('输出')
      }
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
      ask(undefined)
    }
  }
  return (
    <main className="studio monitor">
      <header className="top">
        <button className="icon" title={guide ? '返回模板' : '返回任务'} onClick={back}>
          <ArrowLeft />
        </button>
        <div className="stack run-title">
          <strong title={run.requirement}>{run.requirement}</strong>
          <small>
            {run.tree.project} / {run.tree.name} · {flow.name} v{flow.version}
          </small>
        </div>
        <Badge status={status} />
        <Elapsed steps={[{ startedAt: run.createdAt, finishedAt: run.finishedAt }]} />
        <div className="spacer" />
        {canReport && (
          <button onClick={follow} aria-pressed={reportOpen && drawer}>
            交付报告
          </button>
        )}
        {!guide &&
          (status === 'running' || (status === 'pausing' && !run.recovering) || status === 'paused') && (
            <button
              disabled={busy}
              onClick={() => void control(status === 'running' ? 'pause' : 'resume')}
            >
              {status === 'running' ? <Pause /> : <Play />}
              {status === 'running' ? '暂停' : status === 'pausing' ? '取消暂停' : '继续'}
            </button>
          )}
        {!guide && !finished(status) && (
          <button
            className="danger-text"
            disabled={busy}
            onClick={() => ask(release ? 'release' : 'stop')}
          >
            <Square />
            {release ? '释放' : '停止'}
          </button>
        )}
        <button className="icon" title="节点详情" onClick={() => show(!drawer)}>
          <PanelRight />
        </button>
      </header>
      {guide}
      {((run.gate && (!reportOpen || !drawer || node.kind === 'review')) ||
        run.error ||
        run.blocked ||
        error ||
        status === 'stopping' ||
        status === 'pausing') && (
        <div className="warning-bar">
          <CircleAlert size={15} />
          <span>
            {error ||
              run.error ||
              run.gate ||
              run.blocked ||
              (status === 'pausing'
                ? run.recovering
                  ? '正在核对原请求，完成后暂停'
                  : '当前节点完成后暂停'
                : isCommand(node)
                  ? '正在终止本地命令'
                  : '已停止调度，正在等待原会话结束')}
          </span>
          {status === 'failed' && !run.stopRequested && (
            <button
              disabled={busy}
              onClick={() => (retryRead || run.gate ? void control('retry') : ask('retry'))}
            >
              <RefreshCw />
              {run.gate ? '恢复确认' : retryRead ? '重新读取' : '重试节点'}
            </button>
          )}
          {run.blocked && <button onClick={follow}>定位会话</button>}
          {status === 'waiting' && <button onClick={follow}>处理</button>}
        </div>
      )}
      <div className="workspace">
        <Canvas
          flow={flow}
          run={run}
          selected={selected.length ? selected : [current]}
          select={(fn) => {
            select(fn)
            if (Array.isArray(fn) && fn.length) {
              choose(0)
              showTab('输出')
              show(true)
            }
          }}
        />
        <aside ref={detail} className={'inspector scroll ' + (drawer ? 'visible' : '')}>
          <header>
            <ListTree size={16} />
            <h4>{reportOpen ? '交付报告' : viewing.name}</h4>
            {reportOpen && (
              <button
                className="quiet"
                onClick={() => {
                  select([current])
                  choose(0)
                  showTab(status === 'waiting' && node.kind === 'approval' ? '输入' : '输出')
                }}
              >
                查看节点
              </button>
            )}
            <div className="spacer" />
            <button className="icon compact" title="关闭详情" onClick={() => show(false)}>
              <X />
            </button>
          </header>
          {viewing.id !== current && (
            <button className="quiet" onClick={follow}>
              跟随当前节点
            </button>
          )}
          {reportOpen ? (
            <Delivery run={run} demo={!!guide} inspect={inspect}>
              {decision}
            </Delivery>
          ) : step ? (
            <>
              <div className="row">
                <Badge status={step.status} />
                <Elapsed steps={[step]} />
                <select
                  aria-label="节点轮次"
                  value={round}
                  onChange={(e) => choose(Number(e.target.value))}
                >
                  <option value={0}>最新 · 第 {rounds.length} 轮</option>
                  {rounds.map((s) => (
                    <option key={s.attempt} value={s.attempt}>
                      第 {s.attempt} 轮
                    </option>
                  ))}
                </select>
              </div>
              {viewing.id === current && step === last && decision}
              {step.command && (
                <small className={step.command.code !== 0 ? 'attention' : 'clean'}>
                  {commandResult(step.command)}
                  {step.command.truncated && ' · 输出已截断'}
                </small>
              )}
              {step.exit && viewing.kind === 'condition' && (
                <small>本轮出口 · {labels[step.exit]}</small>
              )}
              {run.inherited && steps.indexOf(step) < run.inherited.count && (
                <small>来自原任务的前置记录，本次未重新执行。</small>
              )}
              {restart && finished(status) && !run.shortened && viewing.kind !== 'end' && (
                <button onClick={() => restart(steps.indexOf(step))}>
                  <Play />
                  从此节点继续
                </button>
              )}
              <nav className="tabs">
                {(['输出', '输入', '变更', '会话', '配置'] as const).map((t) => (
                  <button key={t} aria-current={tab === t} onClick={() => showTab(t)}>
                    {t}
                  </button>
                ))}
              </nav>
              {tab === '变更' ? (
                <Changes key={step.nodeId + step.attempt} changes={step.changes} />
              ) : tab === '配置' ? (
                <Configuration node={viewing} run={run} />
              ) : tab === '会话' ? (
                <div className="session">
                  {run.blocked && step === last && (
                    <p className="notice">请在对应的 Orca Chat 中处理。可复制 ID 核对原会话。</p>
                  )}
                  {step.reviewers ? (
                    <ReviewerDetails step={step} node={viewing} tab={tab} />
                  ) : (
                    <>
                      <small>Orca 会话 ID</small>
                      {step.sessionId ? <CopySession id={step.sessionId} /> : <pre>无独立会话</pre>}
                      {step.turns.map(
                        (t, i) =>
                          t.requestId && (
                            <div key={i}>
                              <small>请求 {i + 1}</small>
                              <pre>{t.requestId}</pre>
                            </div>
                          ),
                      )}
                    </>
                  )}
                  <small>工作目录</small>
                  <pre>{run.tree.path}</pre>
                  <small>启动基线</small>
                  <pre>
                    {run.baseline.head} · {run.baseline.total} 项变更
                  </pre>
                </div>
              ) : guide && viewing.kind === 'end' && tab === '输出' ? (
                <p>
                  人工验收已通过。你可以点选开发和审查节点，切换轮次对照返工前后的结果。退出示例后不会保留记录。
                </p>
              ) : step.reviewers ? (
                <>
                  {tab === '输出' && step.output && (
                    <>
                      <h4>汇总结果</h4>
                      <Output text={step.turns[0].output ?? step.output} merged />
                      {step.manualDecision &&
                        step.turns[0].output &&
                        step.output !== step.turns[0].output && (
                          <p>{step.output.slice(step.turns[0].output.length).trim()}</p>
                        )}
                    </>
                  )}
                  <ReviewerDetails key={tab + step.attempt} step={step} node={viewing} tab={tab} />
                </>
              ) : (
                step.turns.map((t, i) => {
                  const value =
                    tab === '输入'
                      ? t.input
                      : i === step.turns.length - 1 && step.output
                        ? step.output
                        : t.output
                  return (
                    <div key={i}>
                      {step.turns.length > 1 && <small>{i ? '格式修正' : '首次请求'}</small>}
                      {tab === '输出' &&
                      value &&
                      ['review', 'approval', 'end'].includes(viewing.kind) ? (
                        <Output text={value} />
                      ) : (
                        <pre>
                          {value ||
                            (guide && step.status === 'running'
                              ? '使用上方按钮推进示例，查看本轮结果。'
                              : step.status === 'running'
                                ? run.blocked || (isCommand(viewing) ? '命令执行中…' : '等待会话回复…')
                                : '暂无输出')}
                        </pre>
                      )}
                    </div>
                  )
                })
              )}
            </>
          ) : (
            <>
              <small>该节点尚未执行</small>
              <Configuration node={viewing} run={run} />
            </>
          )}
        </aside>
      </div>
      <section className="log">
        <button aria-expanded={logs} className="quiet" onClick={() => expand(!logs)}>
          <Clock3 />
          执行日志 <small>{run.events.length}</small>
          <div className="spacer" />
          {logs ? <ChevronDown /> : <ChevronUp />}
        </button>
        {logs && (
          <div className="scroll" ref={log} role="log">
            {run.events.map((e, i) => (
              <div key={i}>
                <time className="mono">
                  {new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false })}
                </time>
                <span>{e.message}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      {confirm && (
        <Dialog
          title={
            confirm === 'stop'
              ? '停止任务？'
              : confirm === 'retry'
                ? '重试当前节点？'
                : '确认释放 Worktree？'
          }
          busy={busy}
          onClose={() => ask(undefined)}
        >
          <p>
            {confirm === 'stop'
              ? '将停止后续调度，不回滚修改。尝试终止运行中的本地命令，已发送的 Codex 请求仍会运行到结束。'
              : confirm === 'retry'
                ? isCommand(node)
                  ? '将重新执行下方命令。请先核实原进程已退出，检查是否会重复修改文件。'
                  : '可能再次发送需求。请先在 Orca 核实上一请求没有被接收。'
                : '请先核实原会话或命令已经停止写入。释放后不再等待，也不会回滚已有修改。'}
          </p>
          {confirm === 'retry' && isCommand(node) && <pre>{node.command}</pre>}
          <footer>
            <button disabled={busy} onClick={() => ask(undefined)}>
              取消
            </button>
            <button className="danger" disabled={busy} onClick={() => void control(confirm)}>
              {confirm === 'stop' ? '确认停止' : confirm === 'retry' ? '确认重试' : '已核实，释放'}
            </button>
          </footer>
        </Dialog>
      )}
    </main>
  )
}

function Changes({ changes, demo }: { changes?: ChangeSet; demo?: boolean }) {
  const [selected, select] = useState<FileChange>()
  if (!changes) return <small>本轮暂无变更快照。执行开发、审查、命令或测试节点后可查看。</small>
  return (
    <section className="changes">
      {demo ? (
        <strong>返工差异</strong>
      ) : (
        <small>比较节点执行前后的工作区内容。同一时段的其他编辑也可能出现在这里。</small>
      )}
      {changes.warning && <p className="notice">{changes.warning}</p>}
      {!changes.warning && !changes.files.length && <p>未检测到文件变更</p>}
      {changes.files.map((file) => (
        <div key={file.path} className="file-change">
          <button className="quiet" disabled={!file.diff} onClick={() => select(file)}>
            <b className={'change-' + file.status}>{file.status}</b>
            <span>{file.path}</span>
          </button>
          {!demo && (
            <small>
              {file.before ? '本轮前已有修改 · ' + file.before : '干净'} → {file.after || '干净'}
            </small>
          )}
          {file.note && <small>{file.note}</small>}
        </div>
      ))}
      {selected && (
        <Dialog title={'Diff · ' + selected.path} onClose={() => select(undefined)}>
          <pre className="patch">
            {selected.diff?.split('\n').map((line, i) => (
              <span
                key={i}
                className={
                  line.startsWith('+')
                    ? 'change-A'
                    : line.startsWith('-')
                      ? 'change-D'
                      : line.startsWith('@@')
                        ? 'change-M'
                        : ''
                }
              >
                {line + '\n'}
              </span>
            ))}
          </pre>
          {selected.note && <small>{selected.note}</small>}
        </Dialog>
      )}
    </section>
  )
}

function Configuration({ node, run }: { node: FlowNode; run: Run }) {
  if (node.kind === 'agent' || node.kind === 'review') {
    const source =
      node.kind === 'agent' && node.session === 'from'
        ? run.flow.nodes.find((n) => n.id === node.from)
        : undefined
    return (
      <div>
        <small>会话策略</small>
        <p>
          {source
            ? '复用「' + source.name + '」'
            : (node.kind === 'agent' ? node.session === 'fresh' : node.fresh)
              ? '每轮新建'
              : '首次新建，后续复用'}
        </p>
        <small>模型 · 思考强度</small>
        <p>{source ? '沿用来源会话' : (node.model || 'Orca 默认') + ' · ' + (node.effort || '默认')}</p>
        <small>Skills</small>
        <p>{node.skills?.join('、') || '未指定'}</p>
        {node.kind === 'review' && (
          <small>
            {node.scope === 'workspace'
              ? '全部未提交变更'
              : node.scope === 'changed'
                ? '仅前置节点涉及的文件'
                : '按需求与审查要求'}{' '}
            · 阻塞阈值 {node.threshold} · 最多返工 {node.maxReworks} 次
          </small>
        )}
        {node.kind === 'review' &&
          node.reviewers?.map((r) => (
            <div key={r.name}>
              <h4>{r.name}</h4>
              <p>{r.prompt}</p>
              <small>
                {r.model || 'Orca 默认'} · {r.effort || '默认'} · {r.skills?.join('、') || '无 Skill'}
              </small>
            </div>
          ))}
      </div>
    )
  }
  if (isCommand(node))
    return (
      <div>
        <small>
          超时 {node.timeout} 秒 · 非零退出{node.onFailure === 'branch' ? '交给条件分支' : '停止调度'}
        </small>
        <pre>{node.command}</pre>
      </div>
    )
  if (node.kind === 'approval') return <pre>{node.prompt}</pre>
  if (node.kind === 'subflow')
    return (
      <small>
        子流程 v{node.refVersion} · {node.boundary === 'enter' ? '传入上一步输出' : '返回子流程结果'}
      </small>
    )
  if (node.kind === 'condition') return <pre>{describe(node, run)}</pre>
  return <small>{node.kind === 'start' ? '接收任务需求' : '汇总上一节点结果'}</small>
}
