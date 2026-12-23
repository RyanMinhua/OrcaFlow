import { useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Copy, Download, FileText, ShieldCheck, Terminal } from 'lucide-react'
import { delivery, markdown, type ReportPart } from '../delivery'
import type { Execution, Run } from '../protocol'
import { Dialog, message } from './common'
import './delivery.css'

export function CopySession({ id }: { id: string }) {
  const [result, setResult] = useState('')
  const text = useRef<HTMLPreElement>(null)
  const address = 'orca_session_id:' + id
  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      setResult('已复制')
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current)
      setResult('请手动复制选中的 ID')
    }
  }
  return (
    <>
      <pre ref={text}>{address}</pre>
      <button className="quiet" onClick={copy}>
        <Copy size={13} />
        复制会话 ID
      </button>
      {result && <small role="status">{result}</small>}
    </>
  )
}

function ExportReport({ run, demo, close }: { run: Run; demo: boolean; close: () => void }) {
  const [parts, setParts] = useState<ReportPart[]>(['reviews', 'tests'])
  const [feedback, show] = useState('')
  const [saving, save] = useState(false)
  const preview = useRef<HTMLTextAreaElement>(null)
  const text = useMemo(() => markdown(run, parts, demo), [run, parts, demo])
  const options: [ReportPart, string][] = [
    ['reviews', '审查结论'],
    ['tests', '测试与命令结果'],
    ['requirement', '任务需求'],
    ['agent', '开发回复'],
    ['comments', '审查摘要'],
  ]
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      show('已复制 Markdown')
    } catch {
      preview.current?.select()
      show('当前窗口无法直接复制，已选中全文，请按 Ctrl / Cmd + C。')
    }
  }
  async function download() {
    if (!orca.files) return
    save(true)
    show('')
    try {
      const result = await orca.files.saveAs({
        suggestedName: 'OrcaFlow-report.md',
        mimeType: 'text/markdown',
        data: text,
      })
      if (result.status === 'saved') show('报告已保存')
    } catch (e) {
      show(message(e))
    } finally {
      save(false)
    }
  }
  return (
    <Dialog title="导出交付报告" onClose={close} busy={saving}>
      <div className="report-export">
        <p>默认只导出执行记录中的状态和数字。勾选正文后，请先核对路径、密钥和私人信息。</p>
        <fieldset disabled={saving}>
          {options.map(([key, label]) => (
            <label key={key} className="consent">
              <input
                type="checkbox"
                checked={parts.includes(key)}
                disabled={key === 'comments' && !parts.includes('reviews')}
                onChange={(e) => {
                  show('')
                  setParts(
                    e.target.checked
                      ? [...parts, key]
                      : parts.filter((p) => p !== key && !(key === 'reviews' && p === 'comments')),
                  )
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <textarea ref={preview} aria-label="Markdown 预览" rows={11} readOnly value={text} />
        {feedback && <small role="status">{feedback}</small>}
      </div>
      <footer>
        {!demo && orca.files && (
          <button disabled={saving} onClick={download}>
            <Download />
            保存 .md
          </button>
        )}
        <button className="primary" disabled={saving} onClick={copy}>
          <Copy />
          复制 Markdown
        </button>
      </footer>
    </Dialog>
  )
}

export function Delivery({
  run,
  demo,
  inspect,
  children,
}: {
  run: Run
  demo: boolean
  inspect: (step: Execution) => void
  children?: ReactNode
}) {
  const [snapshot, setSnapshot] = useState<Run>()
  const { latestAgent, reviews, commands, tests, decisions, reworks, returns, notices } = useMemo(
    () => delivery(run),
    [run],
  )
  const last = run.steps.at(-1)
  const lastReview = reviews.at(-1)
  const previous = run.steps.at(-2)
  const approval =
    run.status === 'waiting' && run.flow.nodes.some((n) => n.id === run.current && n.kind === 'approval')
  // Retain the actual rendered question, especially for a plan or a custom approval mid-flow.
  const input = approval && last ? last.turns[0].input : ''
  const question =
    last?.output &&
    input.endsWith('\n\n' + last.output) &&
    (previous === lastReview?.step || previous === latestAgent?.step)
      ? input.slice(0, -last.output.length).trim()
      : input
  return (
    <section className="delivery" aria-label="任务交付报告">
      <div className="delivery-head">
        <div>
          <strong>
            {demo ? '模拟体验 · ' : ''}
            {run.status === 'waiting'
              ? '等待你的决定'
              : run.status === 'completed'
                ? '流程已完成'
                : '流程已停止'}
          </strong>
          <small>
            自动返工 {reworks} 次 · 人工退回 {returns} 次
          </small>
        </div>
        <button title="导出交付报告" onClick={() => setSnapshot(run)}>
          <FileText size={15} />
          导出
        </button>
      </div>
      <details className="delivery-request">
        <summary>任务需求</summary>
        <p>{run.requirement}</p>
      </details>
      {question && !demo && (
        <div className="delivery-question">
          <strong>{run.flow.nodes.find((n) => n.id === run.current)?.name}</strong>
          <p>{question}</p>
        </div>
      )}
      {latestAgent && (
        <section>
          <button className="quiet evidence" onClick={() => inspect(latestAgent.step)}>
            <strong>Codex 自述</strong>
            <small>
              {latestAgent.node?.name} · 第 {latestAgent.step.attempt} 轮
            </small>
            <ChevronRight size={14} />
          </button>
          <p className="response-excerpt">{latestAgent.step.output}</p>
        </section>
      )}
      {lastReview && (
        <section>
          <h4>
            <ShieldCheck size={15} />
            独立审查 <small>{reviews.length} 轮</small>
          </h4>
          {[...reviews].reverse().map((r) => (
            <div key={r.index} className="delivery-review">
              <button className="quiet evidence" onClick={() => inspect(r.step)}>
                <span>
                  {r.node.name} · 第 {r.step.attempt} 轮
                </span>
                <b className={r.passed ? 'clean' : 'attention'}>{r.label}</b>
                <ChevronRight size={14} />
              </button>
              <small>
                {[
                  r.decision,
                  r.stale ? '后续有开发步骤' : '',
                  r.issues.length
                    ? r.issues.length +
                      ' 个问题 · ' +
                      [...new Set(r.issues.map((i) => i.severity))].join(' / ')
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {r.reviewers && (
                <small>{r.reviewers.map((v) => v.name + ' · ' + v.label).join(' / ')}</small>
              )}
              {r === lastReview && (
                <div className="review-result">
                  {r.summary && <p className="response-excerpt">{r.summary}</p>}
                  {r.issues.map((issue, i) => (
                    <article key={i}>
                      <small>
                        {issue.severity} · {issue.file}
                        {issue.line ? ':' + issue.line : ''}
                      </small>
                      <p>{issue.description}</p>
                      <p>建议：{issue.suggestion}</p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {!!commands.length && (
        <section>
          <h4>
            <Terminal size={15} />
            测试与命令 <small>测试 {tests.length} 次</small>
          </h4>
          {commands.map((c) => (
            <div key={c.index}>
              <button className="quiet evidence" onClick={() => inspect(c.step)}>
                <span>
                  {c.node.name} · 第 {c.step.attempt} 轮
                </span>
                <b className={c.ok ? 'clean' : 'attention'}>{c.label}</b>
                <ChevronRight size={14} />
              </button>
              <small>
                {c.node.command}
                {c.stale ? ' · 后续有开发步骤' : ''}
                {c.step.command?.truncated ? ' · 输出已截断' : ''}
              </small>
            </div>
          ))}
        </section>
      )}
      {!!decisions.length && (
        <section>
          <h4>人工决定</h4>
          {decisions.map(({ step, node, index }) => (
            <button key={index} className="quiet evidence" onClick={() => inspect(step)}>
              <span>
                {node?.name} · 第 {step.attempt} 轮
              </span>
              {step.exit === 'approve' ? '同意' : '退回'}
              <ChevronRight size={14} />
            </button>
          ))}
        </section>
      )}
      {!!notices.length && (
        <div className="delivery-notes">
          {notices.map((n) => (
            <small key={n}>{n}</small>
          ))}
        </div>
      )}
      {children}
      {snapshot && <ExportReport run={snapshot} demo={demo} close={() => setSnapshot(undefined)} />}
    </section>
  )
}
