import { useEffect, useMemo, useState } from 'react'
import { GitBranch, Play, RefreshCw, CalendarClock } from 'lucide-react'
import { isCommand, type Workflow } from '../flow'
import { compileFlow } from '../subflows'
import { matchWorkspace, type TaskDraft } from '../dispatch'
import { triggerError, type TriggerSpec } from '../triggers'
import { TriggerFields } from './Triggers'
import { Preflight } from './Preflight'
import { finished, type Run, type Worktree, type Baseline, type Summary } from '../protocol'
import { Dialog, message } from './common'

export function Launch({
  initial,
  draft,
  flows,
  runs,
  unreadable,
  checkpoint,
  close,
  started,
  scheduled,
}: {
  initial: string
  draft?: TaskDraft
  flows: Workflow[]
  runs: Summary[]
  unreadable: number
  checkpoint?: { run: Run; index: number }
  close: () => void
  started: (run: Run) => void
  scheduled: () => void
}) {
  const [trees, setTrees] = useState<Worktree[]>([])
  const [treeId, selectTree] = useState(checkpoint?.run.tree.id ?? '')
  const [flowId, selectFlow] = useState(initial || flows[0]?.id || '')
  const [requirement, type] = useState(checkpoint?.run.requirement ?? draft?.requirement ?? '')
  const [spec, setSpec] = useState<TriggerSpec>()
  const [authorized, authorize] = useState('')
  const [baseline, setBaseline] = useState<Baseline>()
  const [busy, setBusy] = useState(false)
  const [loading, load] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [error, fail] = useState('')
  const [limited, setLimited] = useState(false)
  const [confirmed, confirm] = useState('')
  const [checked, setChecked] = useState('')
  const tree = trees.find((w) => w.id === treeId)
  const active = runs.find((r) => r.treeId === treeId && !finished(r.status))
  const flow = flows.find((f) => f.id === flowId)
  const step = checkpoint?.run.steps[checkpoint.index]
  const compiled = useMemo<{ flow?: Workflow; dependencies?: string; error?: string }>(() => {
    if (!flow) return { error: '请选择可用的流程模板' }
    try {
      return checkpoint ? { flow, dependencies: '' } : compileFlow(flow, flows)
    } catch (e) {
      return { error: message(e) }
    }
  }, [flow, flows, checkpoint])
  const graph = compiled.flow
  const commands = graph?.nodes.filter(isCommand) ?? []
  const nested = graph?.nodes.filter((n) => n.kind === 'subflow' && n.boundary === 'enter') ?? []
  const parallel =
    graph?.nodes.flatMap((n) =>
      n.kind === 'review' && n.reviewers?.length ? [n.reviewers.length + 1] : [],
    ) ?? []
  const signature = JSON.stringify([
    treeId,
    tree?.path,
    tree?.branch,
    flowId,
    flow?.version,
    compiled.dependencies,
    commands,
    spec,
  ])
  const permission = JSON.stringify([signature, requirement, baseline?.fingerprint])
  const ready =
    (!commands.length || confirmed === signature) &&
    (!unreadable || checked === treeId) &&
    (!spec || permission === authorized)
  const invalid =
    compiled.error || (spec && (unreadable ? '有任务无法恢复，暂不能自动执行' : triggerError(spec)))
  useEffect(() => {
    let mounted = true
    load(true)
    confirm('')
    setChecked('')
    fail('')
    setBaseline(undefined)
    orca.plugin
      .request('worktrees')
      .then((data) => {
        if (!mounted) return
        setTrees(data.trees)
        setLimited(data.truncated)
        if (checkpoint) {
          if (!data.trees.some((w) => w.id === checkpoint.run.tree.id)) fail('找不到原任务的 Worktree')
        } else
          selectTree((id) =>
            data.trees.some((w) => w.id === id)
              ? id
              : draft?.workspace
                ? matchWorkspace(draft.workspace, data.trees)
                : (data.active ?? ''),
          )
      })
      .catch((e) => {
        if (mounted) fail(message(e))
      })
      .finally(() => {
        if (mounted) load(false)
      })
    return () => {
      mounted = false
    }
  }, [refresh])
  useEffect(() => {
    if (!tree || loading) return
    const controller = new AbortController()
    setBaseline(undefined)
    fail('')
    orca.plugin
      .request('preview', { treeId: tree.id }, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setBaseline(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [tree, loading])
  async function start() {
    if (
      !flow ||
      !tree ||
      !baseline ||
      busy ||
      !ready ||
      invalid ||
      active ||
      loading ||
      !requirement.trim()
    )
      return
    setBusy(true)
    try {
      const params = {
        treeId,
        flowId,
        version: flow.version,
        requirement,
        fingerprint: baseline.fingerprint,
        dependencies: compiled.dependencies,
        commandsConfirmed: commands.length > 0 && ready,
        checkedInterrupted: unreadable > 0 && checked === treeId,
        ...(checkpoint
          ? {
              checkpoint: {
                id: checkpoint.run.id,
                revision: checkpoint.run.revision,
                index: checkpoint.index,
              },
            }
          : {}),
      }
      if (spec) {
        await orca.plugin.request(
          'createTrigger',
          { ...params, spec, authorized: permission === authorized },
          { timeoutMs: 60000 },
        )
        scheduled()
      } else started(await orca.plugin.request('start', params, { timeoutMs: 60000 }))
    } catch (e) {
      fail(message(e))
      setBusy(false)
    }
  }
  return (
    <Dialog title={checkpoint ? '从此节点继续' : '新建任务'} onClose={close} busy={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void start()
        }}
      >
        <fieldset disabled={busy}>
          {draft && (
            <section className="notice dispatch-note">
              <strong>{draft.source === 'tapd' ? 'TAPD 待办' : '外部任务'} · 发派草稿</strong>
              <div>{draft.title}</div>
              <small>请核对需求、工作区和流程。确认前不会执行。</small>
              {!loading && draft.workspace && !tree && (
                <div>找不到发派指定的本地工作树，请手动选择。原目标为 {draft.workspace}</div>
              )}
            </section>
          )}
          {checkpoint && step && (
            <section className="notice">
              从「{flow?.nodes.find((n) => n.id === step.nodeId)?.name}」第 {step.attempt}{' '}
              轮开始，保留之前 {checkpoint.index} 次节点结果。
              将使用原流程快照和新会话创建任务，原记录保留。文件不会回滚，请核实当前目录适合再次执行。
            </section>
          )}
          <label>
            已有 Worktree
            <div className="row">
              <select
                aria-label="已有 Worktree"
                value={treeId}
                disabled={loading || !!checkpoint}
                onChange={(e) => {
                  setBaseline(undefined)
                  confirm('')
                  setChecked('')
                  selectTree(e.target.value)
                }}
              >
                {!trees.length && (
                  <option value="">{loading ? '读取中…' : '没有可用的本地 Git Worktree'}</option>
                )}
                {!!trees.length && !tree && <option value="">请选择已有 Worktree</option>}
                {trees.map((w) => (
                  <option value={w.id} key={w.id}>
                    {w.project} / {w.name}
                    {w.branch === w.name ? '' : ' · ' + (w.branch || '游离 HEAD')}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="icon"
                title="刷新 Worktree"
                onClick={() => setRefresh((n) => n + 1)}
              >
                <RefreshCw />
              </button>
            </div>
          </label>
          {tree && (
            <small className="path">
              <GitBranch size={13} />
              {tree.path}
            </small>
          )}
          {limited && <small>Orca 返回的列表不完整，请刷新确认。</small>}
          {unreadable > 0 && (
            <label className="notice consent">
              <input
                type="checkbox"
                required
                checked={!!treeId && checked === treeId}
                onChange={(e) => setChecked(e.target.checked ? treeId : '')}
              />
              {unreadable} 条记录无法恢复。我已核实此目录没有遗留的会话或命令正在执行。
            </label>
          )}
          {tree && !baseline && !error && <small>正在核对 Git 状态…</small>}
          {baseline &&
            (baseline.total ? (
              <details className="notice">
                <summary>启动前有 {baseline.total} 项变更，点击核对</summary>
                <pre>
                  {baseline.changes.join('\n')}
                  {baseline.total > baseline.changes.length ? '\n…仅列出前 80 项' : ''}
                </pre>
                节点前后将记录可获取的差异，同时段的外部编辑无法自动归属。
              </details>
            ) : (
              <small className="clean">工作区干净 · {baseline.head.slice(0, 8)}</small>
            ))}
          <label>
            执行流程
            <select
              aria-label="执行流程"
              value={flow?.id ?? ''}
              disabled={!!checkpoint}
              onChange={(e) => selectFlow(e.target.value)}
            >
              {!flow && <option value="">请选择流程</option>}
              {flows.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} · v{f.version}
                </option>
              ))}
            </select>
          </label>
          {flow && <small>{flow.description}</small>}
          {graph && <Preflight key={refresh} flow={graph} baseline={baseline} />}
          <label>
            任务需求
            <textarea
              rows={5}
              maxLength={12000}
              placeholder="描述需求、验收条件或粘贴任务链接…"
              value={requirement}
              readOnly={!!checkpoint}
              onChange={(e) => type(e.target.value)}
              required
            />
          </label>
          {!checkpoint && (
            <TriggerFields
              value={spec}
              onChange={(value) => {
                setSpec(value)
                authorize('')
              }}
            />
          )}
          {!!nested.length && (
            <details className="notice">
              <summary>
                已展开 {nested.length} 个子流程 · 共 {graph?.nodes.length} 个节点
              </summary>
              {nested.map(
                (n) =>
                  n.kind === 'subflow' && (
                    <div key={n.id}>
                      {n.name} · v{n.refVersion}
                    </div>
                  ),
              )}
            </details>
          )}
          {graph?.nodes.some((n) => n.kind === 'agent' || n.kind === 'review') && (
            <small>将在所选目录启动真实 Codex 会话。开发节点可修改文件。</small>
          )}
          {!!parallel.length && (
            <small>
              含 {parallel.length} 个并行审查节点，单个节点最多同时使用 {Math.max(...parallel)} 个独立
              Codex 会话。
            </small>
          )}
          {commands.length > 0 && (
            <section className="confirm-commands">
              <strong>本地命令 · {commands.length}</strong>
              <small>以当前用户权限执行，可能修改文件或访问网络。分支和返工可能重复运行命令。</small>
              {commands.map((n) => (
                <div key={n.id}>
                  <small>
                    {n.name} · 超时 {n.timeout} 秒
                  </small>
                  <pre>{n.command}</pre>
                </div>
              ))}
              <label className="consent">
                <input
                  type="checkbox"
                  checked={confirmed === signature}
                  required
                  onChange={(e) => confirm(e.target.checked ? signature : '')}
                />
                已核对并允许在所选目录执行以上命令
              </label>
            </section>
          )}
          {spec && (
            <label className="notice consent">
              <input
                type="checkbox"
                checked={authorized === permission}
                required
                onChange={(e) => authorize(e.target.checked ? permission : '')}
              />
              我允许按以上条件在所选工作树自动执行此流程，触发时无需再次确认。
            </label>
          )}
          {(error || active || invalid) && (
            <div role="alert" className="notice">
              {error || (active ? '该 Worktree 已有任务，请先在「任务执行」中处理。' : invalid)}
            </div>
          )}
        </fieldset>
        <footer>
          <button type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={
              !tree ||
              !baseline ||
              !requirement.trim() ||
              !!invalid ||
              !!active ||
              busy ||
              loading ||
              !ready
            }
          >
            {spec ? <CalendarClock /> : <Play />}
            {spec ? (busy ? '正在创建…' : '创建触发器') : busy ? '启动中…' : '开始执行'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
