import type { Workflow, Port } from './flow'
import type { ChangeSet } from './changes'
import type { StatisticsData } from './statistics'
import type { TriggerSpec, TriggerRecord, TriggerControl } from './triggers'
import type { TaskDraft } from './dispatch'
import type { Attention, NotificationKind } from './attention'

export type Catalog = {
  skills: { name: string; description: string }[]
  models: { id: string; efforts: string[] }[]
  warnings: string[]
}

export type Worktree = { id: string; name: string; path: string; branch: string; project: string }
export type Baseline = {
  head: string
  branch: string
  changes: string[]
  total: number
  fingerprint: string
}
export type RunStatus =
  'running' | 'pausing' | 'paused' | 'waiting' | 'failed' | 'stopping' | 'stopped' | 'completed'
export type StepStatus =
  'running' | 'success' | 'nonzero' | 'rework' | 'waiting' | 'failed' | 'cancelled'
export type Turn = { input: string; requestId?: string; output?: string }
export type ReviewExecution = {
  name: string
  sessionId?: string
  turns: Turn[]
  output: string
  startedAt: number
  finishedAt?: number
  blocked?: string
  error?: string
}
export type Execution = {
  nodeId: string
  attempt: number
  status: StepStatus
  startedAt: number
  finishedAt?: number
  sessionId?: string
  reviewers?: ReviewExecution[]
  turns: Turn[]
  output: string
  outputTruncated?: boolean
  incomingFeedback?: string
  manualDecision?: boolean
  exit?: Port
  changes?: ChangeSet
  command?: { code: number | null; timedOut: boolean; aborted: boolean; truncated: boolean }
}
export type Run = {
  id: string
  flow: Workflow
  tree: Worktree
  baseline: Baseline
  requirement: string
  status: RunStatus
  current: string
  createdAt: number
  finishedAt?: number
  bindings: Record<string, string>
  reworks: Record<string, number>
  feedback: string
  steps: Execution[]
  events: { time: number; message: string }[]
  gate?: string
  blocked?: string
  error?: string
  revision: number
  stopRequested?: boolean
  recovering?: boolean
  inherited?: { id: string; count: number }
  shortened?: boolean
}
export const finished = (s: RunStatus) => s === 'completed' || s === 'stopped'
export type Summary = Pick<
  Run,
  'id' | 'status' | 'revision' | 'createdAt' | 'finishedAt' | 'blocked'
> & {
  treeId: string
  workspace: string
  title: string
  flowName: string
  nodeName: string
  attempt: number
  attention?: Attention
}
export function needsAttention(r: Pick<Summary, 'status' | 'blocked'>) {
  return !!r.blocked || r.status === 'waiting' || r.status === 'failed' || r.status === 'paused'
}
export type Action = 'pause' | 'resume' | 'stop' | 'approve' | 'reject' | 'retry' | 'release'
export type Control = { id: string; revision: number; action: Action; feedback?: string }
export type Start = {
  flowId: string
  version: number
  treeId: string
  requirement: string
  fingerprint: string
  dependencies?: string
  commandsConfirmed?: boolean
  checkedInterrupted?: boolean
  checkpoint?: { id: string; revision: number; index: number }
}
export type Library = {
  flows: Workflow[]
  runs: Summary[]
  notifications: boolean
  notificationKinds?: NotificationKind[]
  unreadable: number
}

declare module 'orca' {
  interface PluginRequests {
    library: { output: Library }
    receiveDraft: { output: TaskDraft | null }
    statistics: { input: { flowId?: string }; output: StatisticsData }
    triggers: { output: TriggerRecord[] }
    triggerControl: { input: TriggerControl; output: null }
    createTrigger: { input: Start & { spec: TriggerSpec; authorized: boolean }; output: TriggerRecord }
    catalog: { output: Catalog }
    notifications: { input: { enabled: boolean } | { kinds: NotificationKind[] }; output: null }
    removeRun: { input: { id: string }; output: null }
    worktrees: { output: { trees: Worktree[]; active?: string; truncated: boolean } }
    preview: { input: { treeId: string }; output: Baseline }
    save: { input: Workflow; output: Workflow }
    importTemplates: { input: { text: string }; output: Workflow }
    remove: { input: { id: string; version: number }; output: null }
    start: { input: Start; output: Run }
    run: { input: { id: string }; output: Run }
    control: { input: Control; output: Run }
  }
  interface PluginPanelEvents {
    changed: { id: string }
  }
}
