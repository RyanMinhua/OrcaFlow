import { target } from './flow'
import type { Run } from './protocol'

export const notificationKinds = [
  'permission',
  'question',
  'review',
  'approval',
  'acceptance',
  'failed',
  'paused',
  'completed',
] as const
export type NotificationKind = (typeof notificationKinds)[number]
export type Attention = {
  kind: Exclude<NotificationKind, 'completed'>
  reason: string
  // Parallel reviewers can be waiting on two different interactions at once.
  alsoQuestion?: boolean
}

export const notificationTitles = {
  permission: '等待会话授权',
  question: '等待回答追问',
  review: '审查转人工',
  approval: '等待人工确认',
  acceptance: '等待验收',
  failed: '执行异常',
  paused: '任务已暂停',
  completed: '任务已完成',
}

// Use the frozen graph and actual exit, never a template or user-editable node name.
export function attentionFor(run: Run): Attention | undefined {
  if (run.status === 'failed') {
    return { kind: 'failed', reason: run.error?.split('\n', 1)[0].slice(0, 140) || '请核对执行记录' }
  }
  if (run.status === 'paused') return { kind: 'paused', reason: '调度已暂停，可继续执行或停止任务' }
  if (run.status === 'waiting') {
    const node = run.flow.nodes.find((n) => n.id === run.current)
    if (node?.kind === 'review') return { kind: 'review', reason: run.gate || '需要判断审查结果' }
    const prior = run.steps.at(-2)
    if (prior?.exit === 'manual')
      return { kind: 'review', reason: '审查已转交人工确认，请核对上一轮结果' }
    const next = target(run.flow, run.current, 'approve')
    if (run.flow.nodes.some((n) => n.id === next && n.kind === 'end'))
      return { kind: 'acceptance', reason: '核对交付报告，确认后结束流程' }
    return { kind: 'approval', reason: '核对当前步骤的输入，决定是否继续' }
  }
  if (run.blocked) {
    const reviewers = run.steps.at(-1)?.reviewers?.filter((r) => r.blocked)
    const pending = reviewers?.length ? reviewers.map((r) => r.blocked!) : [run.blocked]
    const permission = pending.some((s) => s.includes('授权'))
    return {
      kind: permission ? 'permission' : 'question',
      reason: run.blocked,
      ...(permission && pending.some((s) => !s.includes('授权')) ? { alsoQuestion: true } : {}),
    }
  }
}
