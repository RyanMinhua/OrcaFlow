import { isCommand } from './flow'
import type { Execution, Run } from './protocol'
import { effectiveVerdict, readReport } from './review'

export function commandResult(result: Execution['command']) {
  if (!result) return '无退出记录'
  if (result.timedOut) return '命令超时'
  if (result.aborted) return '命令已终止'
  return result.code == null ? '进程异常结束' : '退出码 ' + result.code
}

const verdictLabels = { pass: '通过', changes_requested: '需返工', manual: '需人工判断' }
function assessment(text: string, threshold: Parameters<typeof effectiveVerdict>[1]) {
  const report = readReport(text)
  const verdict = report && effectiveVerdict(report, threshold)
  return {
    label: verdict ? verdictLabels[verdict] : '无有效结论',
    passed: verdict === 'pass',
    summary: report?.summary,
    issues: report?.issues ?? [],
  }
}

// Derive the view from the frozen run, without persisting a second copy of its outputs.
export function delivery(run: Run) {
  const inherited = run.inherited?.count ?? 0
  const nodes = new Map(run.flow.nodes.map((n) => [n.id, n]))
  const rows = run.steps.slice(inherited).map((step, i) => ({
    step,
    node: nodes.get(step.nodeId),
    index: i + inherited,
  }))
  const latestAgent = rows.findLast(
    ({ node, step }) => node?.kind === 'agent' && step.status === 'success',
  )
  const lastDev = rows.findLast(({ node }) => node?.kind === 'agent')?.index ?? -1
  const commands = rows.flatMap(({ node, step, index }) => {
    if (!node || !isCommand(node)) return []
    const result = step.command
    return [
      {
        index,
        step,
        node,
        label: commandResult(result),
        ok: result?.code === 0 && !result.aborted && !result.timedOut && step.status === 'success',
        stale: index < lastDev,
      },
    ]
  })
  const reviews = rows.flatMap(({ node, step, index }) => {
    if (node?.kind !== 'review') return []
    // A user may have accepted a failed review and appended feedback to step.output.
    const text = step.turns.at(-1)?.output ?? step.output
    const incomplete =
      step.status === 'cancelled' || step.status === 'failed' || step.status === 'running'
    const result = assessment(incomplete ? '' : text, node.threshold)
    const reviewers = step.reviewers?.map((r) => ({
      name: r.name,
      label: r.error ? '异常' : !r.finishedAt ? '未完成' : assessment(r.output, node.threshold).label,
    }))
    const decision = step.manualDecision
      ? step.exit === 'pass'
        ? '人工接受'
        : '人工退回'
      : step.exit === 'rework'
        ? '自动返工'
        : step.exit === 'manual'
          ? '转人工'
          : ''
    return [{ ...result, index, step, node, reviewers, decision, stale: index < lastDev }]
  })
  const reworks = rows.filter(({ step }) => step.exit === 'rework' && !step.manualDecision).length
  const returns = rows.filter(
    ({ step }) => step.exit === 'reject' || (step.exit === 'rework' && step.manualDecision),
  ).length
  const decisions = rows.filter(({ node, step }) => node?.kind === 'approval' && step.manualDecision)
  const tests = commands.filter((c) => c.node.kind === 'test')
  const notices: string[] = []
  if (run.status === 'stopped') notices.push('任务已停止，文件修改未回滚。')
  if (inherited) notices.push('续跑沿用的 ' + inherited + ' 步未重新执行，以下仅统计本次执行。')
  if (run.shortened) notices.push('记录已缩短，部分内容需在原会话核实。')
  if (!tests.length) notices.push('本次没有测试节点的执行记录。')
  else if (tests.every((c) => c.stale)) notices.push('最近一次开发后未重新执行测试节点。')
  if (!reviews.length) notices.push('本次没有独立审查记录。')
  else if (reviews.every((r) => r.stale)) notices.push('最近一次开发后未重新审查。')
  if (rows.some(({ step }) => step.outputTruncated || step.command?.truncated))
    notices.push('部分输出已截断。')
  return { latestAgent, commands, tests, reviews, reworks, returns, decisions, notices }
}

export type ReportPart = 'requirement' | 'agent' | 'reviews' | 'tests' | 'comments'
const statuses: Partial<Record<Run['status'], string>> = {
  completed: '已完成',
  stopped: '已停止',
  waiting: '等待人工处理',
}
const quoted = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '    ' + line)
    .join('\n')

// Only generated labels and numeric evidence are shared by default. Even node names and the
// first line of a task can contain paths, session IDs or copied ticket details.
export function markdown(run: Run, parts: ReportPart[], demo = false) {
  const data = delivery(run)
  const lines = [
    '# Orca Flow · ' + (demo ? '模拟体验' : '任务交付报告'),
    '',
    '- 状态 · ' + (statuses[run.status] ?? '未完成'),
    '- 自动返工 ' + data.reworks + ' 次 · 人工退回 ' + data.returns + ' 次',
  ]
  if (run.finishedAt)
    lines.push('- 总耗时 ' + Math.max(0, Math.round((run.finishedAt - run.createdAt) / 1000)) + ' 秒')
  for (const { step, index } of data.decisions)
    lines.push('- 第 ' + (index + 1) + ' 步 · ' + (step.exit === 'approve' ? '人工同意' : '人工退回'))
  if (parts.includes('requirement')) lines.push('', '## 任务需求', '', quoted(run.requirement))
  if (parts.includes('agent') && data.latestAgent)
    lines.push('', '## Codex 最近一次开发回复（自述）', '', quoted(data.latestAgent.step.output))
  if (parts.includes('reviews') && data.reviews.length) {
    lines.push('', '## 独立审查', '')
    for (const r of data.reviews) {
      lines.push(
        '- 第 ' +
          (r.index + 1) +
          ' 步 · 第 ' +
          r.step.attempt +
          ' 轮 · ' +
          r.label +
          ' · ' +
          r.issues.length +
          ' 个问题' +
          (r.decision ? ' · ' + r.decision : '') +
          (r.stale ? ' · 后续有开发步骤' : ''),
      )
      if (r.reviewers)
        r.reviewers.forEach((v, i) => lines.push('  - 审查者 ' + (i + 1) + ' · ' + v.label))
      if (parts.includes('comments') && r.summary) lines.push('', quoted(r.summary), '')
    }
  }
  if (parts.includes('tests') && data.commands.length) {
    lines.push('', '## 测试与命令', '')
    for (const c of data.commands)
      lines.push(
        '- 第 ' +
          (c.index + 1) +
          ' 步 · ' +
          (c.node.kind === 'test' ? '测试' : '命令') +
          ' · ' +
          c.label +
          (c.stale ? ' · 后续有开发步骤' : '') +
          (c.step.command?.truncated ? ' · 输出已截断' : ''),
      )
  }
  if (data.notices.length) lines.push('', '## 需核实', '', ...data.notices.map((n) => '- ' + n))
  return lines.join('\n') + '\n'
}
