import { effectiveVerdict, mergeReports, readReport } from '../review'
import {
  isCommand,
  labels,
  target,
  uid,
  validate,
  type CommandNode,
  type FlowNode,
  type Port,
  type Workflow,
} from '../flow'
import type { ChangeSet } from '../changes'
import type { runCommand } from './command'
import {
  finished,
  type Baseline,
  type Control,
  type Execution,
  type ReviewExecution,
  type Run,
  type Worktree,
} from '../protocol'
import type { Chat } from './cli'
import { checkInput, makeInput, previous, reformat, reviewFiles, reviewInputs } from './prompts'
import { evaluate } from '../conditions'

type ReviewNode = Extract<FlowNode, { kind: 'review' }>
const bindingKey = (id: string, index: number) => (index ? id + ':review:' + index : id)
const acknowledged = (s: Execution | ReviewExecution) => !!s.sessionId && !!s.turns.at(-1)?.requestId
type Save = (snapshot: Run) => Promise<void>
export type ExecutionTools = {
  track?: (tree: Worktree) => Promise<() => Promise<ChangeSet>>
  command?: (tree: Worktree, node: CommandNode, signal: AbortSignal) => ReturnType<typeof runCommand>
}
export class RunCapacityError extends Error {}
export function createRun(flow: Workflow, tree: Worktree, baseline: Baseline, requirement: string): Run {
  const errors = validate(flow)
  if (errors.length) throw Error(errors[0])
  if (flow.nodes.some((n) => n.kind === 'subflow' && !n.boundary))
    throw Error('启动前需要展开全部子流程')
  if (!requirement.trim()) throw Error('请填写任务需求')
  return {
    id: uid(),
    flow: structuredClone(flow),
    tree,
    baseline,
    requirement: requirement.trim(),
    current: flow.nodes.find((n) => n.kind === 'start')!.id,
    createdAt: Date.now(),
    status: 'running',
    steps: [],
    events: [],
    revision: 0,
    bindings: {},
    reworks: {},
    feedback: '',
  }
}

// Branch from a historical step without mutating the source record or reusing its live
// conversations. Only fully completed prefix entries are available to expressions.
export function fromCheckpoint(source: Run, index: number, tree: Worktree, state: Baseline) {
  const step = source.steps[index]
  if (!finished(source.status) || !step || source.shortened)
    throw Error('请选择已结束且记录完整的任务节点')
  const run = createRun(source.flow, tree, state, source.requirement)
  run.current = step.nodeId
  run.inherited = { id: source.id, count: index }
  run.steps = structuredClone(source.steps.slice(0, index))
  if (run.steps.some((s) => !s.finishedAt)) throw Error('前置执行记录不完整')
  // A "from" agent needs its source to execute on every path in the new run.
  for (const node of run.flow.nodes) {
    if (node.kind !== 'agent' || node.session !== 'from') continue
    const visited = new Set<string>()
    const reaches = (id: string): boolean => {
      if (id === node.from || visited.has(id)) return false
      visited.add(id)
      return id === node.id || run.flow.edges.some((e) => e.source === id && reaches(e.target))
    }
    if (reaches(run.current)) {
      const name = run.flow.nodes.find((n) => n.id === node.from)!.name
      throw Error('「' + node.name + '」依赖前置会话，请从「' + name + '」或更早的节点继续')
    }
  }
  for (const s of run.steps)
    if (s.exit === 'rework' && !s.manualDecision)
      run.reworks[s.nodeId] = (run.reworks[s.nodeId] ?? 0) + 1
  const prior = run.steps.at(-1)
  run.feedback =
    step.incomingFeedback ?? (prior?.exit === 'reject' || prior?.exit === 'rework' ? prior.output : '')
  run.events.push({
    time: run.createdAt,
    message:
      '从「' +
      run.flow.nodes.find((n) => n.id === step.nodeId)!.name +
      '」继续 · 保留前 ' +
      index +
      ' 次节点结果，使用新会话',
  })
  return run
}

// One driver per run. Controls mutate synchronously, then queue their snapshots in the same
// order. No agent is called from a panel request and no second driver can consume an edge.
export class Engine {
  private writing: Promise<void> = Promise.resolve()
  private driving = false
  private changes?: () => Promise<ChangeSet>
  private process?: AbortController
  private ended: boolean
  constructor(
    readonly run: Run,
    private chat: Chat,
    private save: Save,
    private report: (error: unknown) => void = () => {},
    private tools: ExecutionTools = {},
  ) {
    this.ended = finished(run.status)
  }
  get released() {
    return this.ended && finished(this.run.status)
  }
  private get node() {
    return this.run.flow.nodes.find((n) => n.id === this.run.current)!
  }
  private get active() {
    return this.run.steps.findLast((s) => s.finishedAt === undefined)
  }
  private get stopping() {
    return !!this.run.stopRequested || this.run.status === 'stopping' || this.run.status === 'stopped'
  }
  private get scheduled() {
    return ['running', 'pausing', 'stopping'].includes(this.run.status)
  }

  private log(message: string) {
    this.run.events.push({ time: Date.now(), message })
  }
  private checkpoint() {
    // Keep patch previews from consuming the space needed by send receipts and replies.
    let budget = 150_000
    for (let i = this.run.steps.length - 1; i >= 0; i--) {
      const step = this.run.steps[i]
      if (!step.changes?.files.length) continue
      budget -= new TextEncoder().encode(JSON.stringify(step.changes)).byteLength
      if (budget < 0)
        step.changes = { files: [], warning: '已超出本次任务的变更预览容量，请查看后续轮次。' }
    }
    this.run.revision++
    const snapshot = structuredClone(this.run)
    const write = this.writing.then(async () => {
      try {
        await this.save(snapshot)
        if (finished(snapshot.status)) this.ended = true
      } catch (error) {
        // An earlier waiting snapshot still owns this path on disk. Until the terminal
        // checkpoint is durable, retain the lock and allow only an explicit release.
        if (finished(snapshot.status)) {
          this.run.status = 'failed'
          this.run.stopRequested = true
          delete this.run.finishedAt
        }
        throw error
      }
    })
    this.writing = write.catch(this.report)
    return write
  }
  async settled() {
    await this.writing
  }
  async start() {
    this.log('任务启动 · ' + this.run.tree.name + ' · 基线 ' + this.run.baseline.total + ' 项变更')
    await this.checkpoint()
    this.drive()
  }

  // At restart only an acknowledged turn may be observed automatically. Even a successful
  // read pauses at the next boundary before any new command, send or launch.
  async recover() {
    const { run, active: step, node } = this
    // A request can also have failed while polling before the restart. On an explicit
    // re-read, taking a new "before" snapshot would hide changes already made.
    const records = step?.reviewers ?? (step ? [step] : [])
    if (
      step &&
      !step.changes &&
      run.status !== 'waiting' &&
      records.some((record) => record.turns.some((turn) => turn.requestId))
    )
      step.changes = { files: [], warning: '工作进程重启，缺少本轮开始时的文件快照。' }
    if (!this.scheduled) return
    if (records.some(acknowledged) && (node.kind === 'agent' || node.kind === 'review')) {
      run.recovering = true
      this.log('已恢复断点，正在核对原会话请求，没有自动重发')
      if (!this.stopping) run.status = 'pausing'
    } else if (step && (isCommand(node) || node.kind === 'agent' || node.kind === 'review')) {
      step.changes = { files: [], warning: '工作进程重启，无法确定本轮文件变更。' }
      await this.fail(
        Error(
          isCommand(node)
            ? '命令执行期间工作进程重启，请核实原进程已结束。没有自动重跑。'
            : '工作进程重启，缺少请求回执。请先核实会话状态，没有自动重发。',
        ),
      )
      return
    } else if (this.stopping) this.cancel()
    else {
      run.status = 'paused'
      this.log('已恢复节点断点，等待继续')
    }
    try {
      await this.checkpoint()
      this.drive()
    } catch (error) {
      await this.fail(error)
    }
  }

  private async fail(error: unknown) {
    if (finished(this.run.status) && !(error instanceof RunCapacityError)) return
    const run = this.run
    if (error instanceof RunCapacityError) {
      // A record too large for the host bridge must still be inspectable and releasable.
      // Never feed an abbreviated output to a subsequent node.
      run.stopRequested = true
      run.shortened = true
      run.feedback = ''
      const shorten = (text: string) =>
        text.length > 320 ? text.slice(0, 320) + '…（原文见 Orca 会话）' : text
      for (const step of run.steps) {
        delete step.changes
        delete step.incomingFeedback
        for (const record of [step, ...(step.reviewers ?? [])]) {
          record.output = shorten(record.output)
          for (const turn of record.turns) {
            turn.input = shorten(turn.input)
            if (turn.output) turn.output = shorten(turn.output)
          }
        }
      }
    }
    const message = error instanceof Error ? error.message : String(error)
    if (!finished(run.status)) run.status = 'failed'
    run.error = message
    if (this.active) {
      this.active.status = 'failed'
      if (isCommand(this.node)) this.active.finishedAt = Date.now()
    }
    this.log('执行异常 · ' + message)
    await this.checkpoint().catch(this.report)
  }

  private drive() {
    if (this.driving || !this.scheduled) return
    this.driving = true
    void this.loop()
      .catch((error) => this.fail(error))
      .finally(() => {
        this.driving = false
        if (this.scheduled) this.drive()
      })
  }

  private async loop() {
    while (this.scheduled) {
      if (!this.active) {
        if (this.stopping) {
          this.cancel()
          await this.checkpoint()
          return
        }
        if (this.run.status === 'pausing') {
          this.run.status = 'paused'
          await this.checkpoint()
          return
        }
        this.enter()
        await this.checkpoint()
        if (!this.active) continue
      }
      if (!this.scheduled) return
      const step = this.active!
      const node = this.node
      if (isCommand(node) || node.kind === 'agent' || node.kind === 'review') {
        if (this.tools.track && !this.changes && !step.changes && !this.stopping) {
          try {
            this.changes = await this.tools.track(this.run.tree)
          } catch {
            step.changes = { files: [], warning: '无法读取本轮开始时的 Git 快照。' }
          }
        }
        if (!this.scheduled) return
      }
      if (node.kind === 'review' && node.reviewers?.length) {
        await this.parallel(node, step)
      } else if (node.kind === 'agent' || node.kind === 'review') {
        await this.agent(node, step)
      } else if (isCommand(node)) {
        await this.command(node, step)
      } else if (node.kind === 'condition') {
        const port = evaluate(node, this.run) ? 'yes' : 'no'
        step.output = previous(this.run)
        this.log(node.name + ' · 选择「' + labels[port] + '」出口')
        this.move(step, port)
      } else if (node.kind === 'start') {
        step.output = this.run.requirement
        this.move(step, 'next')
      } else if (node.kind === 'subflow') {
        step.output = previous(this.run)
        this.move(step, 'next')
      } else if (node.kind === 'approval') {
        this.gate(step, '等待人工确认')
      } else if (node.kind === 'end') {
        step.output = previous(this.run)
        step.status = 'success'
        step.finishedAt = Date.now()
        this.run.finishedAt = step.finishedAt
        this.run.status = 'completed'
        this.log('任务已完成')
      }
      await this.checkpoint()
    }
  }
  private async finishChanges(step: Execution) {
    const collect = this.changes
    this.changes = undefined
    if (!collect) return
    try {
      step.changes = await collect()
    } catch {
      step.changes = { files: [], warning: '无法比较本轮文件变更，请在 Worktree 检查。' }
    }
    if (step.changes.files.length)
      this.log(this.node.name + ' · ' + step.changes.files.length + ' 个文件变化')
  }

  private async command(node: CommandNode, step: Execution) {
    if (this.stopping) return this.cancel()
    if (!this.tools.command) throw Error('当前宿主不支持执行命令')
    this.process = new AbortController()
    try {
      const { output, ...result } = await this.tools.command(this.run.tree, node, this.process.signal)
      step.output = output
      step.command = result
    } finally {
      this.process = undefined
      await this.finishChanges(step)
    }
    if (this.stopping) return this.cancel()
    const { code, timedOut, aborted } = step.command
    if (timedOut) throw Error(node.name + ' 已超时（' + node.timeout + ' 秒）')
    if (code == null || aborted) throw Error(node.name + ' 进程被中断')
    this.log(node.name + ' · 退出码 ' + code)
    if (code !== 0 && node.onFailure !== 'branch') throw Error(node.name + ' 失败，退出码 ' + code)
    this.move(step, 'next')
  }
  private enter() {
    const { run, node } = this
    const attempt = 1 + run.steps.filter((s) => s.nodeId === node.id).length
    const limited = node.kind === 'review' && node.scope === 'changed'
    const files = limited ? reviewFiles(run) : undefined
    const input = limited && !files ? '仅审查前置节点涉及的文件' : makeInput(node, run, attempt, files)
    const header =
      node.kind === 'review' || node.kind === 'agent'
        ? '[Orca Flow · ' + node.name + ' · ' + run.id.slice(1, 9) + '/' + (run.steps.length + 1) + ']\n'
        : ''
    const text = header ? checkInput(header + input) : input
    const step: Execution = {
      nodeId: node.id,
      attempt,
      status: 'running',
      startedAt: Date.now(),
      output: '',
      turns: [{ input: text }],
      ...(run.feedback ? { incomingFeedback: run.feedback } : {}),
    }
    if (node.kind === 'review' && node.reviewers?.length && (!limited || files))
      step.reviewers = reviewInputs(node, run, attempt, text, files)
    run.steps.push(step)
    // These steps pass previous text on. A second condition must not treat a clipped
    // command log as a complete result just because the first only checked its exit code.
    if (
      node.kind === 'condition' ||
      node.kind === 'approval' ||
      node.kind === 'end' ||
      node.kind === 'subflow'
    ) {
      const prior = run.steps.at(-2)
      if (prior?.outputTruncated || prior?.command?.truncated) step.outputTruncated = true
    }
    this.log(node.name + ' · 第 ' + attempt + ' 轮开始')
    if (limited && !files) {
      step.output = '前置节点记录的文件范围为空、不完整或超过上限，未发送审查请求。请人工核对。'
      this.manual(step, step.output)
    } else if (node.kind === 'approval') {
      step.output = previous(run)
      this.gate(step, '等待人工确认')
    }
  }
  private gate(step: Execution, reason: string) {
    this.run.status = 'waiting'
    this.run.gate = reason
    step.status = 'waiting'
    this.log(reason)
  }
  private move(step: Execution, port: Port) {
    const next = target(this.run.flow, step.nodeId, port)
    if (!next) throw Error('出口未连接：' + this.node.name)
    step.exit = port
    step.finishedAt = Date.now()
    step.status = step.command?.code
      ? 'nonzero'
      : port === 'rework' || port === 'reject'
        ? 'rework'
        : 'success'
    this.log(
      this.node.name +
        (step.status === 'nonzero'
          ? ' · 未通过，转条件分支'
          : step.status === 'rework'
            ? ' · 已退回'
            : ' · 完成'),
    )
    this.run.current = next
    if (this.run.status === 'pausing') {
      this.run.status = 'paused'
      this.log('流程已暂停')
    }
  }

  private async exchange(
    node: Extract<FlowNode, { kind: 'agent' | 'review' }>,
    step: Execution,
    index = 0,
  ) {
    const { run } = this
    const reviewer = step.reviewers?.[index]
    const record = reviewer ?? step
    const label = reviewer ? node.name + ' · ' + reviewer.name : node.name
    const key = bindingKey(node.id, index)
    const options = node.kind === 'review' && index ? node.reviewers![index - 1] : node
    const canSend = () =>
      this.scheduled && !this.stopping && !run.recovering && !step.reviewers?.some((r) => r.error)
    let justLaunched = false
    if (!record.sessionId) {
      if (!canSend()) return
      const fresh = node.kind === 'review' ? node.fresh : node.session === 'fresh'
      const source = node.kind === 'agent' && node.session === 'from' ? node.from : key
      const bound = fresh ? undefined : run.bindings[source]
      if (node.kind === 'agent' && node.session === 'from' && !bound) throw Error('前置会话不可用')
      const session =
        bound ?? (await this.chat.launch(run.tree, { model: options.model, effort: options.effort }))
      if (finished(run.status)) return
      justLaunched = !bound
      if (
        !bound &&
        run.steps.some(
          (s) => s.sessionId === session || s.reviewers?.some((r) => r.sessionId === session),
        )
      )
        throw Error('新建的会话与已有会话冲突')
      run.bindings[key] = session
      record.sessionId = session
      this.log(label + ' · ' + (bound ? '复用' : '新建') + ' Codex 会话 ' + session.slice(0, 8))
      await this.checkpoint()
    }
    const turn = record.turns.at(-1)!
    if (!turn.requestId) {
      if (!canSend()) return
      if (!justLaunched) await this.chat.checkBinding(run.tree, record.sessionId)
      if (!canSend()) return
      const receipt = await this.chat.send(record.sessionId, turn.input)
      // A concurrent pause/stop write can fail while send is in flight. Keep the
      // acknowledgement even then, so an explicit retry never resends this turn.
      if (finished(run.status)) return
      turn.requestId = receipt
      this.log(label + ' · 已发送请求 ' + turn.requestId.slice(0, 8))
      await this.checkpoint()
    }
    while (turn.output === undefined && this.scheduled) {
      const result = await this.chat.poll(record.sessionId, turn.requestId, turn.input)
      if (!this.scheduled) return
      let blocked = result.done ? undefined : result.blocked
      if (reviewer) {
        if (blocked) reviewer.blocked = blocked
        else delete reviewer.blocked
        blocked =
          step
            .reviewers!.filter((r) => r.blocked)
            .map((r) => r.name + ' · ' + r.blocked)
            .join('；') || undefined
      }
      if (result.done) {
        turn.output = result.output
        record.output = result.output
      }
      if (run.blocked !== blocked) {
        if (blocked) run.blocked = blocked
        else delete run.blocked
        this.log(blocked ?? '原会话已继续')
        if (!result.done) await this.checkpoint()
      }
    }
  }

  private async agent(node: Extract<FlowNode, { kind: 'agent' | 'review' }>, step: Execution) {
    const { run } = this
    await this.exchange(node, step)
    if (!this.scheduled) return
    if (this.stopping && !step.turns.at(-1)?.requestId) return this.cancel()
    const reformatting = node.kind === 'review' && step.turns.length === 1 && !readReport(step.output)
    if (!reformatting || this.stopping) await this.finishChanges(step)
    if (this.stopping) {
      this.cancel()
      return
    }
    run.feedback = ''
    if (node.kind === 'agent') this.move(step, 'next')
    else this.review(node, step)
    if (run.recovering) {
      delete run.recovering
      if (reformatting && run.status === 'pausing') {
        run.status = 'paused'
        this.log('已取得原回复，继续后将请求格式修正')
      }
    }
  }

  private async parallel(node: ReviewNode, step: Execution) {
    const { run } = this
    const reviews = step.reviewers
    if (!reviews || reviews.length !== node.reviewers!.length + 1)
      throw Error('并行审查记录不完整，请核实原会话状态')
    for (const [index, r] of reviews.entries()) {
      const key = bindingKey(node.id, index)
      const session = r.sessionId ?? (node.fresh ? undefined : run.bindings[key])
      if (
        r.name !== (index ? node.reviewers![index - 1].name : '主审') ||
        (r.sessionId && r.sessionId !== run.bindings[key]) ||
        (session && Object.entries(run.bindings).some(([k, id]) => k !== key && id === session)) ||
        (!r.sessionId && r.turns.some((turn) => turn.requestId)) ||
        (r.finishedAt !== undefined && (!acknowledged(r) || r.turns.at(-1)?.output !== r.output))
      )
        throw Error('并行审查会话与原记录不匹配，请核实会话')
    }
    const missing = run.recovering ? reviews.filter((r) => !acknowledged(r)) : []
    for (const r of reviews) delete r.error

    // A sibling may still be saving its receipt. Never release the path or enable retry
    // until all the requests we know about have been observed or have reported an error.
    const results = await Promise.allSettled(
      reviews.map(async (r, index) => {
        if (r.finishedAt !== undefined) return
        try {
          await this.exchange(node, step, index)
          if (!this.scheduled || r.turns.at(-1)?.output === undefined) return
          if (r.turns.length > 1 || readReport(r.output) || this.stopping) {
            r.finishedAt = Date.now()
            this.log(node.name + ' · ' + r.name + ' · 已收到回复')
          }
          await this.checkpoint()
        } catch (error) {
          if (!this.scheduled) return
          r.error =
            (error instanceof Error ? error.message : String(error)).slice(0, 500) || '审查会话异常'
          this.log(node.name + ' · ' + r.name + ' · ' + r.error)
          throw error
        }
      }),
    )
    if (!this.scheduled) return
    for (const result of results)
      if (result.status === 'rejected' && result.reason instanceof RunCapacityError) throw result.reason
    if (missing.length) {
      delete run.recovering
      for (const r of missing) r.error = '工作进程重启，缺少请求回执。请先核实会话状态，没有自动重发。'
    }
    const errors = reviews.filter((r) => r.error)
    if (errors.length) throw Error(errors.map((r) => r.name + ' · ' + r.error).join('；'))
    if (this.stopping) {
      await this.finishChanges(step)
      return this.cancel()
    }
    // Only stage corrections after the entire round settled. A sibling poll can
    // fail, and re-reading that receipt must not treat a future send as missing.
    const corrections = reviews.filter((r) => r.finishedAt === undefined)
    if (corrections.length) {
      for (const r of corrections) {
        if (r.turns.length !== 1 || r.turns[0].output === undefined || !acknowledged(r))
          throw Error('并行审查回复不完整，请核实原会话')
        this.requestCorrection(r, r.name)
      }
      // Recovery may read receipts, but sending even a format correction needs a resume.
      if (run.recovering) {
        delete run.recovering
        run.status = 'paused'
        this.log('已取得原回复，继续后将请求格式修正')
      }
      return
    }
    await this.finishChanges(step)
    if (!this.scheduled) return
    if (this.stopping) return this.cancel()
    delete run.recovering
    run.feedback = ''
    const merged = mergeReports(reviews, node.threshold)
    step.output = JSON.stringify(merged)
    step.turns[0].output = step.output
    this.log(
      node.name + ' · 汇总 ' + reviews.length + ' 份审查结果 · ' + merged.issues.length + ' 个问题',
    )
    this.review(node, step, merged)
  }

  private requestCorrection(record: Execution | ReviewExecution, name?: string) {
    const { run } = this
    const ref = run.id.slice(1, 9) + '/' + run.steps.length + (name ? ' · ' + name : '')
    this.log((name ?? this.node.name) + ' · 输出格式异常，请求重新整理一次')
    record.turns.push({ input: '[Orca Flow · ' + ref + ' · 格式修正]\n' + reformat })
  }

  private review(node: ReviewNode, step: Execution, result = readReport(step.output)) {
    const { run } = this
    if (!result && step.turns.length === 1) {
      this.requestCorrection(step)
      return
    }
    const count = run.reworks[node.id] ?? 0
    if (result && result.verdict !== 'manual') {
      if (effectiveVerdict(result, node.threshold) === 'pass') {
        this.log(node.name + ' · 审查通过')
        this.move(step, 'pass')
        return
      }
      const prior = readReport(
        run.steps.findLast((s) => s !== step && s.nodeId === node.id)?.output ?? '',
      )
      if (
        prior &&
        result.issues.some((a) =>
          prior.issues.some(
            (b) => a.file === b.file && a.line === b.line && a.description === b.description,
          ),
        )
      )
        this.log('连续两轮出现相同问题，请关注审查意见')
      if (count < node.maxReworks) {
        run.reworks[node.id] = count + 1
        run.feedback = step.output
        this.log(
          '自动返工 ' + (count + 1) + '/' + node.maxReworks + ' · ' + result.issues.length + ' 个问题',
        )
        this.move(step, 'rework')
        return
      }
    }
    const reason = !result
      ? '审查结果两次格式异常，需人工判断'
      : result.verdict === 'manual'
        ? '审查请求人工判断'
        : node.maxReworks === 0
          ? '审查未通过，未启用自动返工'
          : '已达自动返工上限 ' + node.maxReworks + ' 次'
    this.manual(step, reason)
  }

  private manual(step: Execution, reason: string) {
    if (target(this.run.flow, step.nodeId, 'manual')) {
      this.log(reason + '，转人工确认')
      this.move(step, 'manual')
    } else this.gate(step, reason)
  }

  private cancel() {
    const { run } = this
    this.changes = undefined
    if (finished(run.status)) return
    if (this.active) {
      this.active.status = 'cancelled'
      this.active.finishedAt = Date.now()
    }
    run.status = 'stopped'
    run.finishedAt = Date.now()
    delete run.gate
    delete run.blocked
    delete run.error
    delete run.recovering
    this.log('已停止后续调度，保留现有修改')
  }

  async control({ id, action, feedback = '', revision }: Control) {
    const { run, node } = this
    if (run.id !== id || finished(run.status)) throw Error('该任务已结束或不存在')
    const step = this.active
    const note = feedback.trim()
    if (action !== 'stop' && action !== 'pause' && revision !== run.revision)
      throw Error('任务状态已更新，请刷新后操作')
    if (action === 'pause' && run.status === 'running') {
      run.status = step ? 'pausing' : 'paused'
      this.log(step ? '当前节点结束后暂停' : '流程已暂停')
    } else if (action === 'resume' && (run.status === 'paused' || run.status === 'pausing')) {
      if (run.recovering) throw Error('正在核对原请求，完成后可继续')
      run.status = 'running'
      this.log('继续调度')
    } else if (action === 'stop' && run.status !== 'failed' && run.status !== 'stopping') {
      run.stopRequested = true
      if (
        step &&
        step.status === 'running' &&
        run.status !== 'paused' &&
        (node.kind === 'agent' || node.kind === 'review' || isCommand(node))
      ) {
        run.status = 'stopping'
        this.process?.abort()
        this.log(
          isCommand(node) ? '已停止调度，正在终止命令' : '已停止调度，等待在途请求结束后释放 Worktree',
        )
      } else this.cancel()
    } else if (action === 'release' && (run.status === 'failed' || run.status === 'stopping')) {
      if (this.process) throw Error('请等待本地命令结束')
      this.log('人工确认释放 Worktree')
      this.cancel()
    } else if (action === 'retry' && run.status === 'failed') {
      delete run.error
      if (step && run.gate && !run.stopRequested) {
        this.gate(step, run.gate)
      } else {
        run.status = run.stopRequested ? 'stopping' : run.recovering ? 'pausing' : 'running'
        if (step) step.status = 'running'
        this.log(
          step?.turns.at(-1)?.requestId
            ? '重新查询原请求'
            : run.stopRequested
              ? '继续停止任务'
              : '人工重试当前节点',
        )
      }
    } else if ((action === 'approve' || action === 'reject') && run.status === 'waiting' && step) {
      const port = node.kind === 'review' ? (action === 'approve' ? 'pass' : 'rework') : action
      if (!target(run.flow, node.id, port)) throw Error('此出口未配置连线')
      run.feedback = [action === 'reject' ? step.output : '', note].filter(Boolean).join('\n\n')
      const decision = action === 'approve' ? '人工同意' : '人工退回'
      step.manualDecision = true
      this.log(decision + (note ? ' · 已附意见' : ''))
      if (node.kind === 'approval')
        step.output = decision + (note ? '：' + note : '') + '\n\n' + step.output
      else if (note) step.output += '\n\n人工意见：' + note
      delete run.gate
      run.status = 'running'
      this.move(step, port)
    } else throw Error('当前状态不支持此操作')
    try {
      await this.checkpoint()
      this.drive()
    } catch (error) {
      await this.fail(error)
      throw error
    }
  }
}
