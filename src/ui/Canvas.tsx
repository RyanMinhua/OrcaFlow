import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  ReactFlow,
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  Position,
  getBezierPath,
  useReactFlow,
  type Node,
  type NodeProps,
  type Edge,
  type EdgeProps,
  type XYPosition,
  type Connection,
} from '@xyflow/react'
import { Plus, Trash2 } from 'lucide-react'
import { graphlib, layout } from '@dagrejs/dagre'
import {
  canConnect,
  kinds,
  labels,
  outlets,
  type FlowNode,
  type Kind,
  type Workflow,
  type Link,
  type Port,
} from '../flow'
import { finished, type Execution, type Run } from '../protocol'
import { Badge, Elapsed, icons } from './common'

const nodeTypes = { flow: Box }
const edgeTypes = { route: Route }
type BoxNode = Node<{ node: FlowNode; steps?: Execution[]; current: boolean; ended: boolean }, 'flow'>
type RouteEdge = Edge<
  { label: string; back: boolean; left: boolean; insert?: () => void; remove?: () => void },
  'route'
>
type Props = {
  flow: Workflow
  run?: Run
  selected: string[]
  select: Dispatch<SetStateAction<string[]>>
  change?: (flow: Workflow) => void
  insert?: (edge: Link | XYPosition) => void
  add?: (kind: Kind, point: XYPosition) => void
}
export const width = 218,
  height = 78
export const fitOptions = { padding: { x: '26%', y: '7%' }, maxZoom: 1.08 } as const
export function arrange(flow: Workflow) {
  const graph = new graphlib.Graph()
    .setGraph({ rankdir: 'TB', ranksep: 66, nodesep: 128 })
    .setDefaultEdgeLabel(() => ({}))
  for (const n of flow.nodes) graph.setNode(n.id, { width, height })
  for (const e of flow.edges)
    if (e.port !== 'rework' && e.port !== 'reject') graph.setEdge(e.source, e.target)
  layout(graph)
  return {
    ...flow,
    nodes: flow.nodes.map((n) => ({
      ...n,
      x: graph.node(n.id).x - width / 2,
      y: graph.node(n.id).y - height / 2,
    })),
  }
}

function description(n: FlowNode) {
  switch (n.kind) {
    case 'start':
      return '接收任务需求'
    case 'agent':
      return { reuse: 'Codex · 返工复用', fresh: 'Codex · 每轮新建', from: 'Codex · 复用前置' }[
        n.session
      ]
    case 'review':
      if (n.reviewers?.length) return 1 + n.reviewers.length + ' 个独立会话 · 并行审查'
      return n.maxReworks ? '独立会话 · 最多返工 ' + n.maxReworks + ' 次' : '独立会话 · 人工处理'
    case 'subflow':
      return n.flowId ? '启动时展开最新保存版本' : '请选择流程模板'
    case 'approval':
      return '等待人工决策'
    case 'condition':
      return (n.mode === 'all' ? '全部满足' : '任一满足') + ' · ' + n.rules.length + ' 条规则'
    case 'command':
    case 'test':
      return n.command || '待配置命令'
    case 'end':
      return '汇总执行结果'
  }
}
const position = (port: Port) =>
  port === 'rework'
    ? Position.Left
    : port === 'manual' || port === 'reject' || port === 'no'
      ? Position.Right
      : Position.Bottom
function Box({ data, isConnectable }: NodeProps<BoxNode>) {
  const { node: n, steps, current, ended } = data
  const Icon = icons[n.kind]
  const last = steps?.at(-1)
  const status = last?.status ?? (ended ? 'skipped' : 'pending')
  return (
    <div className={['flowbox', n.kind, steps ? status : '', current ? 'current' : ''].join(' ')}>
      {n.kind !== 'start' && (
        <Handle type="target" id="in" position={Position.Top} isConnectable={isConnectable} />
      )}
      {['agent', 'review'].includes(n.kind) &&
        (['left', 'right'] as const).map((side) => (
          <Handle
            key={side}
            type="target"
            id={side}
            className="hidden-port"
            position={side === 'left' ? Position.Left : Position.Right}
            isConnectable={false}
          />
        ))}
      <span className={'tile ' + n.kind}>
        <Icon size={21} />
      </span>
      <div className="stack">
        <strong title={n.name}>{n.name || '未命名节点'}</strong>
        {steps ? (
          <div className="stepmeta">
            <Badge status={status} />
            {last && (
              <>
                <span>×{last.attempt}</span>
                <Elapsed steps={steps} />
              </>
            )}
          </div>
        ) : (
          <small>{description(n)}</small>
        )}
      </div>
      {outlets[n.kind].map((port) => (
        <Handle
          key={port}
          type="source"
          id={port}
          position={position(port)}
          title={labels[port]}
          isConnectable={isConnectable}
          className={'port ' + port}
        >
          {port !== 'next' && <span>{labels[port]}</span>}
        </Handle>
      ))}
    </div>
  )
}
function Route(p: EdgeProps<RouteEdge>) {
  const { sourceX: x, sourceY: y, targetX: tx, targetY: ty, data, selected } = p
  let [path, cx, cy] = getBezierPath(p)
  if (data?.back) {
    const direction = data.left ? -1 : 1
    cx = (data.left ? Math.min(x, tx) : Math.max(x, tx)) + direction * 74
    cy = (y + ty) / 2
    const arc = Math.min(22, Math.abs(ty - y) / 3)
    const dy = Math.sign(ty - y) * arc
    path =
      'M ' +
      x +
      ' ' +
      y +
      ' H ' +
      (cx - direction * arc) +
      ' Q ' +
      cx +
      ' ' +
      y +
      ' ' +
      cx +
      ' ' +
      (y + dy) +
      ' V ' +
      (ty - dy) +
      ' Q ' +
      cx +
      ' ' +
      ty +
      ' ' +
      (cx - direction * arc) +
      ' ' +
      ty +
      ' H ' +
      tx
  }
  return (
    <>
      <BaseEdge id={p.id} path={path} style={p.style} markerEnd={p.markerEnd} interactionWidth={22} />
      <EdgeLabelRenderer>
        <div
          className="edge-label nodrag nopan"
          style={{ transform: 'translate(-50%, -50%) translate(' + cx + 'px,' + cy + 'px)' }}
        >
          {data?.label && <small>{data.label}</small>}
          {data?.insert && (
            <button className="edge-action" title="插入节点" onClick={data.insert}>
              <Plus size={12} />
            </button>
          )}
          {data?.remove && selected && (
            <button className="edge-action delete" title="删除连线" onClick={data.remove}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}
export function Canvas({ flow, run, selected, select, change, insert, add }: Props) {
  const rf = useReactFlow<BoxNode, RouteEdge>()
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      void rf.fitView(fitOptions)
    })
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [rf])
  const [moving, setMoving] = useState<Record<string, XYPosition>>({})
  const [chosen, pickEdge] = useState('')
  const ended = !!run && finished(run.status)
  const nodes: BoxNode[] = flow.nodes.map((n) => ({
    id: n.id,
    type: 'flow',
    position: moving[n.id] ?? { x: n.x, y: n.y },
    selected: selected.includes(n.id),
    // Dimensions are fixed. Retain handle measurements when live run data rerenders nodes.
    width,
    height,
    measured: { width, height },
    ariaLabel: n.name,
    data: {
      node: n,
      steps: run?.steps.filter((s) => s.nodeId === n.id),
      current: !ended && run?.current === n.id,
      ended,
    },
  }))
  const last = run?.steps.findLast((s) => s.exit)
  const edges: RouteEdge[] = flow.edges.map((e) => {
    const from = flow.nodes.find((n) => n.id === e.source)
    const id = e.source + '-' + e.port
    const back = e.port === 'rework' || e.port === 'reject',
      left = e.port === 'rework'
    const taken = run?.steps.some((s) => s.nodeId === e.source && s.exit === e.port)
    const active =
      taken && !ended && last?.nodeId === e.source && last.exit === e.port && run?.status === 'running'
    const color =
      chosen === id
        ? 'var(--accent)'
        : active
          ? 'var(--blue)'
          : taken
            ? back
              ? 'var(--orange)'
              : 'var(--accent)'
            : 'var(--wire)'
    const count =
      from?.kind === 'review' && left ? (run?.reworks[e.source] ?? 0) + '/' + from.maxReworks : ''
    return {
      id,
      source: e.source,
      target: e.target,
      sourceHandle: e.port,
      targetHandle: back ? (left ? 'left' : 'right') : 'in',
      selected: chosen === id,
      type: 'route',
      animated: active,
      style: {
        stroke: color,
        strokeWidth: taken ? 2.6 : 2,
        ...(back && !taken ? { strokeDasharray: '5 4' } : {}),
      },
      markerEnd: { type: 'arrowclosed' as const, color, width: 15, height: 15 },
      data: {
        back,
        left,
        label: back ? labels[e.port] + (run && count ? ' ' + count : '') : '',
        insert: insert && !back && e.port !== 'manual' ? () => insert(e) : undefined,
        remove: change
          ? () => {
              change({ ...flow, edges: flow.edges.filter((l) => l !== e) })
              pickEdge('')
            }
          : undefined,
      },
    }
  })
  function connectable(c: Connection | Edge) {
    const from = flow.nodes.find((n) => n.id === c.source),
      to = flow.nodes.find((n) => n.id === c.target)
    return !!from && !!to && canConnect(from, to, c.sourceHandle as Port)
  }
  function point(e: { clientX: number; clientY: number }) {
    const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    return { x: pos.x - width / 2, y: pos.y - height / 2 }
  }
  function drop(moved: Node[]) {
    const next = flow.nodes.map((n) => {
      const move = moved.find((m) => m.id === n.id)
      return move ? { ...n, ...move.position } : n
    })
    setMoving({})
    if (next.some((n, i) => n.x !== flow.nodes[i].x || n.y !== flow.nodes[i].y))
      change?.({ ...flow, nodes: next })
  }
  return (
    <div
      className="canvas"
      ref={container}
      onDragOver={(e) => {
        if (add) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(e) => {
        e.preventDefault()
        const kind = e.dataTransfer.getData('application/orcaflow') as Kind
        if (kinds.includes(kind)) add?.(kind, point(e))
      }}
      onKeyDown={(e) => {
        if (chosen && ['Delete', 'Backspace'].includes(e.key)) {
          e.stopPropagation()
          edges.find((l) => l.id === chosen)?.data?.remove?.()
        }
      }}
    >
      <ReactFlow<BoxNode, RouteEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={fitOptions}
        minZoom={0.08}
        maxZoom={2}
        nodesDraggable={!!change}
        nodesConnectable={!!change}
        deleteKeyCode={null}
        onNodesChange={(changes) => {
          const positions: Record<string, XYPosition> = {}
          const selections = changes.filter((c) => c.type === 'select')
          if (selections.length) {
            select((old) => {
              const ids = new Set(old)
              for (const c of selections)
                if (c.selected) ids.add(c.id)
                else ids.delete(c.id)
              return Array.from(ids)
            })
          }
          for (const c of changes)
            if (c.type === 'position' && c.position && c.dragging) positions[c.id] = c.position
          if (Object.keys(positions).length) setMoving((old) => ({ ...old, ...positions }))
        }}
        onNodeClick={(e, n) => {
          pickEdge('')
          if (!(e.metaKey || e.ctrlKey || e.shiftKey)) select([n.id])
        }}
        onNodeDragStart={() => pickEdge('')}
        onNodeDragStop={(_, n, group) => drop(group.length ? group : [n])}
        onSelectionDragStop={(_, group) => drop(group)}
        onPaneClick={(e) => {
          pickEdge('')
          select([])
          if (e.detail === 2) insert?.(point(e))
        }}
        onEdgeClick={(_, e) => {
          select([])
          pickEdge(e.id)
        }}
        onConnect={(c) => {
          if (!connectable(c)) return
          const port = c.sourceHandle as Port
          change?.({
            ...flow,
            edges: [
              ...flow.edges.filter((e) => e.source !== c.source || e.port !== port),
              { source: c.source, target: c.target, port },
            ],
          })
        }}
        isValidConnection={connectable}
        zoomOnDoubleClick={false}
        snapToGrid
        snapGrid={[12, 12]}
        selectionKeyCode="Shift"
        multiSelectionKeyCode={['Control', 'Meta']}
        panActivationKeyCode="Space"
        panOnDrag
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1.1} color="var(--dot)" />
        <Controls orientation="horizontal" showInteractive={false} fitViewOptions={fitOptions} />
        <MiniMap
          pannable
          zoomable
          nodeBorderRadius={9}
          nodeColor={(n) => (n.selected ? 'var(--accent)' : 'var(--wire)')}
          style={{ width: 112, height: 76 }}
        />
      </ReactFlow>
    </div>
  )
}
