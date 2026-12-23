import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  Bot,
  CircleCheck,
  CircleDot,
  GitFork,
  Blocks,
  SquareTerminal,
  FlaskConical,
  Clock3,
  Flag,
  Hand,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import type { Execution, RunStatus, StepStatus } from '../protocol'

export const icons = {
  start: Play,
  agent: Bot,
  review: ShieldCheck,
  approval: Hand,
  condition: GitFork,
  subflow: Blocks,
  command: SquareTerminal,
  test: FlaskConical,
  end: Flag,
}
export const statuses = {
  running: '执行中',
  waiting: '待确认',
  pausing: '正在暂停',
  paused: '已暂停',
  stopping: '停止中',
  stopped: '已停止',
  failed: '异常',
  completed: '已完成',
  success: '已完成',
  nonzero: '未通过',
  rework: '已退回',
  cancelled: '已取消',
  pending: '待执行',
  skipped: '未执行',
}
const symbols = {
  running: LoaderCircle,
  waiting: Hand,
  pausing: Pause,
  paused: Pause,
  stopping: Square,
  stopped: Square,
  failed: AlertTriangle,
  completed: CircleCheck,
  success: CircleCheck,
  nonzero: AlertTriangle,
  rework: RotateCcw,
  cancelled: Square,
  pending: Clock3,
  skipped: CircleDot,
}
export function Badge({ status }: { status: RunStatus | StepStatus | 'pending' | 'skipped' }) {
  const Icon = symbols[status]
  return (
    <span className={'badge ' + status}>
      <Icon size={13} />
      {statuses[status]}
    </span>
  )
}
export function Brand() {
  return (
    <div className="brand">
      <span>
        <Workflow size={20} />
      </span>
      Orca Flow
    </div>
  )
}
export function Dialog({
  title,
  onClose,
  children,
  busy = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="关闭" disabled={busy} onClick={onClose}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function duration(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .slice(s >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function Elapsed({ steps }: { steps: Pick<Execution, 'startedAt' | 'finishedAt'>[] }) {
  const active = steps.some((s) => !s.finishedAt)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return (
    <span className="mono">
      {duration(steps.reduce((sum, s) => sum + (s.finishedAt ?? Date.now()) - s.startedAt, 0))}
    </span>
  )
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
