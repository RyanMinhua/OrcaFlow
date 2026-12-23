import { titles, type Kind } from './flow'
import { finished, type Run } from './protocol'

type NodeTime = { name: string; kind: Kind; count: number; totalMs: number }

// Keep the response bounded even when the history contains many retired templates.
const flowLimit = 256
const nodeLimit = 12

export type StatisticsData = {
  flows: { id: string; name: string; count: number }[]
  flowCount: number
  total: number
  states: Record<'completed' | 'stopped' | 'failed' | 'running' | 'waiting' | 'paused', number>
  reworks: number
  rejected: number
  timing: { count: number; totalMs: number; medianMs: number; maxMs: number }
  nodes: NodeTime[]
  nodeCount: number
  nodeMs: number
}

function elapsed(start: number, end?: number) {
  if (end === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start)
    return
  return end - start
}

export function statistics(runs: Run[], flowId?: string): StatisticsData {
  const flows = new Map<string, { id: string; name: string; count: number; latest: number }>()
  const nodes = new Map<string, NodeTime & { latest: number }>()
  const durations: number[] = []
  const states = { completed: 0, stopped: 0, failed: 0, running: 0, waiting: 0, paused: 0 }
  let total = 0
  let totalMs = 0
  let nodeMs = 0
  let reworks = 0
  let rejected = 0
  for (const run of runs) {
    const { flow, createdAt, status } = run
    const item = flows.get(flow.id)
    if (!item) flows.set(flow.id, { id: flow.id, name: flow.name, count: 1, latest: createdAt })
    else {
      item.count++
      if (createdAt > item.latest) {
        item.latest = createdAt
        item.name = flow.name
      }
    }
    if (flowId && flow.id !== flowId) continue
    total++
    if (status === 'completed' || status === 'stopped' || status === 'failed' || status === 'paused')
      states[status]++
    else if (status === 'waiting' || run.blocked) states.waiting++
    else states.running++

    const ms = elapsed(createdAt, run.finishedAt)
    if (finished(status) && ms !== undefined) {
      durations.push(ms)
      totalMs += ms
    }

    // Checkpoint runs copy their predecessors' steps and counters verbatim. Count
    // each new decision once, including manual rejections at review gates.
    const byId = new Map(flow.nodes.map((node) => [node.id, node]))
    const expanded = flow.nodes.some((node) => node.kind === 'subflow')
    for (let i = run.inherited?.count ?? 0; i < run.steps.length; i++) {
      const step = run.steps[i]
      const node = byId.get(step.nodeId)
      if (!node || node.kind === 'start' || node.kind === 'end' || node.kind === 'subflow') continue
      if (step.exit === 'reject' || (step.exit === 'rework' && step.manualDecision)) rejected++
      else if (step.exit === 'rework') reworks++
      const duration = elapsed(step.startedAt, step.finishedAt)
      if (duration === undefined || step.status === 'cancelled') continue
      // Expanded graphs assign positional ids to child nodes. A different child
      // template can reuse one of those ids for a completely different step.
      const key = flowId ? node.kind + ':' + node.id + (expanded ? ':' + node.name : '') : node.kind
      const name = flowId ? node.name : titles[node.kind]
      const row = nodes.get(key)
      if (!row) nodes.set(key, { name, kind: node.kind, count: 1, totalMs: duration, latest: createdAt })
      else {
        row.count++
        row.totalMs += duration
        if (createdAt > row.latest) {
          row.name = name
          row.latest = createdAt
        }
      }
      nodeMs += duration
    }
  }
  durations.sort((a, b) => a - b)
  const count = durations.length
  const mid = Math.floor(count / 2)
  const medianMs = count % 2 ? durations[mid] : count ? (durations[mid - 1] + durations[mid]) / 2 : 0
  const recent = [...flows.values()].sort((a, b) => b.latest - a.latest).slice(0, flowLimit)
  const selected = flowId && flows.get(flowId)
  if (selected && !recent.includes(selected)) recent[recent.length - 1] = selected
  return {
    flows: recent.map(({ id, name, count }) => ({ id, name, count })),
    flowCount: flows.size,
    total,
    states,
    reworks,
    rejected,
    timing: { count, totalMs, medianMs, maxMs: durations.at(-1) ?? 0 },
    nodes: [...nodes.values()]
      .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count)
      .slice(0, nodeLimit)
      .map(({ name, kind, count, totalMs }) => ({ name, kind, count, totalMs })),
    nodeCount: nodes.size,
    nodeMs,
  }
}
