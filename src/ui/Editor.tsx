import { useEffect, useRef, useState } from 'react'
import { useReactFlow, type XYPosition } from '@xyflow/react'
import { flowProblems } from '../subflows'
import {
  ArrowLeft,
  Check,
  Copy,
  GripVertical,
  PanelRight,
  Plus,
  Redo2,
  Save,
  Settings2,
  Trash2,
  Undo2,
  WandSparkles,
  X,
} from 'lucide-react'
import {
  kinds,
  isCommand,
  labels,
  levels,
  newNode,
  outlets,
  titles,
  uid,
  type FlowNode,
  type Workflow,
  type Kind,
  type Link,
} from '../flow'
import { Canvas, width, height, fitOptions, arrange } from './Canvas'
import { Dialog, icons, message } from './common'
import { AgentSettings, CommandSettings, ConditionSettings, Reviewers } from './Settings'
import type { Catalog } from '../protocol'

type EditorProps = {
  original: Workflow
  library: Workflow[]
  back: () => void
  saved: (flow: Workflow) => void
  copy: (f: Workflow) => void
}
export function Editor({ original, library, back, saved, copy }: EditorProps) {
  const [flow, set] = useState(original)
  const [base, setBase] = useState(original)
  const [past, undoList] = useState<Workflow[]>([])
  const [future, redoList] = useState<Workflow[]>([])
  const [selected, select] = useState<string[]>([])
  const [drawer, show] = useState(false)
  const [insert, choose] = useState<Link | XYPosition | 'add'>()
  const [leaving, leave] = useState(false)
  const [busy, saving] = useState(false)
  const [error, fail] = useState('')
  const [search, find] = useState('')
  const [catalog, setCatalog] = useState<Catalog>()
  const node = flow.nodes.find((n) => n.id === selected.at(-1))
  const needCatalog = !catalog && (node?.kind === 'agent' || node?.kind === 'review')
  useEffect(() => {
    if (!needCatalog) return
    let active = true
    orca.plugin.request('catalog', undefined, { timeoutMs: 35000 }).then(
      (data) => {
        if (active) setCatalog(data)
      },
      (error) => {
        if (active) setCatalog({ models: [], skills: [], warnings: [message(error)] })
      },
    )
    return () => {
      active = false
    }
  }, [needCatalog])
  const rf = useReactFlow()
  const lastChange = useRef({ key: '', time: 0 })
  const dirty = base.version === 0 || flow !== base
  const problems = flowProblems(flow, library)
  function fit() {
    requestAnimationFrame(() => void rf.fitView({ ...fitOptions, duration: 260 }))
  }
  function change(next: Workflow, key = '') {
    if (busy) return
    const time = Date.now()
    if (!key || key !== lastChange.current.key || time - lastChange.current.time > 650)
      undoList((p) => [...p.slice(-59), flow])
    lastChange.current = { key, time }
    redoList([])
    fail('')
    set(next)
  }
  function restore(undo: boolean) {
    const target = (undo ? past : future).at(-1)
    if (!target || busy) return
    lastChange.current.key = ''
    if (undo) {
      undoList(past.slice(0, -1))
      redoList([...future, flow])
    } else {
      redoList(future.slice(0, -1))
      undoList([...past, flow])
    }
    set(target)
    select([])
  }
  function add(kind: Kind, pos?: XYPosition) {
    const link = insert && insert !== 'add' && 'port' in insert ? insert : undefined
    const point = insert && insert !== 'add' && 'x' in insert ? insert : pos
    const from = flow.nodes.find((n) => n.id === (link?.source ?? node?.id)) ?? flow.nodes.at(-1)
    let x = point?.x ?? from?.x ?? 0
    let y = point?.y ?? (from ? from.y + 144 : 0)
    if (!link && !point) {
      const open = flow.nodes.find(
        (n) => n.kind === 'start' && !flow.edges.some((e) => e.source === n.id),
      )
      if (!node && open) {
        x = open.x
        y = open.y + 144
      }
      while (flow.nodes.some((n) => Math.abs(n.x - x) < width && Math.abs(n.y - y) < height)) y += 144
    }
    const n = newNode(kind, x, y)
    if (n.kind === 'condition' && from && isCommand(from)) {
      n.rules[0] = { ...n.rules[0], field: 'exitCode', op: 'eq', value: '0' }
    }
    const next = { ...flow, nodes: [...flow.nodes, n] }
    if (link && kind !== 'start' && kind !== 'end') {
      next.edges = [
        ...flow.edges.filter((e) => e !== link),
        { ...link, target: n.id },
        { source: n.id, port: outlets[kind][0], target: link.target },
      ]
      change(arrange(next))
    } else change(next)
    select([n.id])
    show(true)
    choose(undefined)
    if (!point) fit()
  }
  function remove() {
    if (!selected.length) return
    change({
      ...flow,
      nodes: flow.nodes.filter((n) => !selected.includes(n.id)),
      edges: flow.edges.filter((e) => !selected.includes(e.source) && !selected.includes(e.target)),
    })
    select([])
  }
  function duplicate() {
    const clones = flow.nodes.filter((n) => selected.includes(n.id) && n.kind !== 'start')
    if (!clones.length) return
    const ids = new Map(clones.map((n) => [n.id, uid()]))
    change({
      ...flow,
      nodes: [
        ...flow.nodes,
        ...clones.map((n) => ({
          ...n,
          id: ids.get(n.id)!,
          x: n.x + 264,
          y: n.y + 24,
          name: n.name.slice(0, 58) + ' 副本',
          ...(n.kind === 'agent' ? { from: ids.get(n.from) ?? n.from } : {}),
          ...(n.kind === 'condition'
            ? { rules: n.rules.map((r) => ({ ...r, source: ids.get(r.source) ?? r.source })) }
            : {}),
        })),
      ],
      edges: [
        ...flow.edges,
        ...flow.edges
          .filter((e) => ids.has(e.source) && ids.has(e.target))
          .map((e) => ({ ...e, source: ids.get(e.source)!, target: ids.get(e.target)! })),
      ],
    })
    select(Array.from(ids.values()))
    fit()
  }
  async function save() {
    if (busy) return
    if (!flow.name.trim() || flow.nodes.some((n) => !n.name.trim())) {
      fail('流程和节点名称不能为空')
      return
    }
    if (!dirty) return
    saving(true)
    try {
      const value = await orca.plugin.request('save', { ...flow, version: base.version })
      lastChange.current.key = ''
      setBase(value)
      set(value)
      fail('')
      saved(value)
    } catch (e) {
      fail(message(e))
    } finally {
      saving(false)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (insert || leaving || busy || document.querySelector('dialog[open]')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (mod && k === 's') {
        e.preventDefault()
        void save()
        return
      }
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable]')) return
      if (mod && ['z', 'y', 'd'].includes(k)) {
        e.preventDefault()
        if (k === 'd') duplicate()
        else restore(k === 'z' && !e.shiftKey)
      } else if (k === 'delete' || k === 'backspace') {
        e.preventDefault()
        remove()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const palette = (isInsert: boolean) => (
    <div className="palette">
      {kinds
        .filter(
          (k) =>
            (!isInsert || !['start', 'end'].includes(k)) &&
            (titles[k] + k).toLowerCase().includes(search.toLowerCase()),
        )
        .map((k) => {
          const Icon = icons[k]
          const disabled = k === 'start' && flow.nodes.some((n) => n.kind === 'start')
          return (
            <button
              key={k}
              draggable={!disabled}
              disabled={disabled}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/orcaflow', k)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => add(k)}
            >
              <span className={'tile ' + k}>
                <Icon />
              </span>
              {titles[k]}
              <GripVertical />
            </button>
          )
        })}
    </div>
  )
  return (
    <main className="studio">
      <header className="top editbar">
        <button
          className="icon"
          title="返回模板"
          disabled={busy}
          onClick={() => (dirty ? leave(true) : back())}
        >
          <ArrowLeft />
        </button>
        <input
          aria-label="流程名称"
          className="title"
          value={flow.name}
          maxLength={64}
          disabled={busy}
          onChange={(e) => change({ ...flow, name: e.target.value }, 'title')}
        />
        <small className="version">{dirty ? '未保存' : 'v' + base.version}</small>
        <div className="spacer" />
        <button
          className="icon"
          title="撤销 Ctrl+Z"
          disabled={!past.length}
          onClick={() => restore(true)}
        >
          <Undo2 />
        </button>
        <button
          className="icon"
          title="重做 Ctrl+Y"
          disabled={!future.length}
          onClick={() => restore(false)}
        >
          <Redo2 />
        </button>
        <button
          className="quiet"
          title="自动布局"
          onClick={() => {
            change(arrange(flow))
            fit()
          }}
        >
          <WandSparkles />
          <span>自动布局</span>
        </button>
        <button
          className="icon compact"
          title="添加节点"
          onClick={() => {
            find('')
            choose('add')
          }}
        >
          <Plus />
        </button>
        <button className="icon" title="属性面板" onClick={() => show(!drawer)}>
          <PanelRight />
        </button>
        <button title="保存 Ctrl+S" disabled={busy || !dirty} onClick={() => void save()}>
          {dirty ? <Save /> : <Check />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="workspace">
        <aside className="toolbox scroll">
          <h4>节点库</h4>
          <input placeholder="搜索节点" value={search} onChange={(e) => find(e.target.value)} />
          {palette(false)}
          <p className="tip">点击或拖入节点，从端口拖线连接。Shift 框选，Ctrl + D 复制，Delete 删除。</p>
        </aside>
        <Canvas
          flow={flow}
          selected={selected}
          select={(fn) => {
            select(fn)
            if (typeof fn !== 'function' && fn.length) show(true)
          }}
          change={change}
          add={add}
          insert={(e) => {
            find('')
            choose(e)
          }}
        />
        <aside className={'inspector scroll ' + (drawer ? 'visible' : '')}>
          <header>
            <Settings2 size={16} />
            <h4>{node ? '节点配置' : '流程设置'}</h4>
            <div className="spacer" />
            <button className="icon compact" title="关闭属性" onClick={() => show(false)}>
              <X />
            </button>
          </header>
          {node ? (
            <>
              <Properties
                key={node.id}
                node={node}
                flow={flow}
                library={library}
                catalog={catalog}
                reload={() => setCatalog(undefined)}
                update={(value, key) =>
                  change(
                    { ...flow, nodes: flow.nodes.map((n) => (n.id === node.id ? value : n)) },
                    key ? node.id + key : '',
                  )
                }
              />
              <div className="row">
                <button disabled={node.kind === 'start' && selected.length === 1} onClick={duplicate}>
                  <Copy />
                  复制
                </button>
                <button className="danger-text" onClick={remove}>
                  <Trash2 />
                  删除{selected.length > 1 ? ' ' + selected.length + ' 个' : ''}
                </button>
              </div>
            </>
          ) : (
            <>
              <label>
                流程描述
                <textarea
                  rows={4}
                  maxLength={240}
                  value={flow.description}
                  placeholder="简述这个流程的用途…"
                  onChange={(e) => change({ ...flow, description: e.target.value }, 'desc')}
                />
              </label>
              <div className="row">
                <small>
                  {flow.nodes.length} 个节点 · {flow.edges.length} 条连线
                </small>
                <button className="quiet" onClick={() => copy(flow)}>
                  <Copy />
                  另存副本
                </button>
              </div>
              <p className="tip">
                点击节点配置提示词和会话策略，点击连线可删除或插入节点。流程模板保存在 Orca 私有存储中。
              </p>
            </>
          )}
          {problems.length > 0 && (
            <section className="notice">
              <b>执行前请检查</b>
              {problems.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
            </section>
          )}
        </aside>
      </div>
      {(error || problems[0]) && (
        <div role="alert" className="warning-bar">
          {error || problems[0]}
        </div>
      )}
      {insert && (
        <Dialog title="添加节点" onClose={() => choose(undefined)}>
          <input placeholder="搜索节点" value={search} onChange={(e) => find(e.target.value)} />
          {palette(insert !== 'add' && 'port' in insert)}
        </Dialog>
      )}
      {leaving && (
        <Dialog title="离开编辑器？" onClose={() => leave(false)}>
          <p>还有未保存的修改。</p>
          <footer>
            <button onClick={() => leave(false)}>继续编辑</button>
            <button className="danger" onClick={back}>
              放弃修改
            </button>
          </footer>
        </Dialog>
      )}
    </main>
  )
}

function Properties({
  node: n,
  flow,
  library,
  catalog,
  reload,
  update,
}: {
  node: FlowNode
  flow: Workflow
  library: Workflow[]
  catalog?: Catalog
  reload: () => void
  update: (node: FlowNode, key?: string) => void
}) {
  return (
    <>
      <label>
        节点名称
        <input
          maxLength={64}
          value={n.name}
          onChange={(e) => update({ ...n, name: e.target.value }, 'name')}
        />
      </label>
      {n.kind === 'subflow' && (
        <>
          <label>
            引用流程
            <select
              value={n.flowId}
              onChange={(e) => {
                const next = library.find((f) => f.id === e.target.value)
                const old = library.find((f) => f.id === n.flowId)
                const rename = n.name === '子流程' || n.name === old?.name
                update({
                  ...n,
                  flowId: e.target.value,
                  name: rename ? (next?.name ?? '子流程') : n.name,
                })
              }}
            >
              <option value="">选择已有模板</option>
              {n.flowId && !library.some((f) => f.id === n.flowId && f.id !== flow.id) && (
                <option value={n.flowId} disabled>
                  原模板不可用
                </option>
              )}
              {library
                .filter((f) => f.id !== flow.id)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} · v{f.version}
                  </option>
                ))}
            </select>
          </label>
          <small>
            在同一 Worktree
            中展开已保存的流程，沿用任务需求，传入上一步输出。返回值为子流程最后一步的输出。每次引用使用独立的会话绑定。
          </small>
        </>
      )}
      {n.kind === 'agent' && (
        <>
          <label>
            会话策略
            <select
              value={n.session}
              onChange={(e) =>
                update({
                  ...n,
                  session: e.target.value as typeof n.session,
                  ...(e.target.value === 'from' ? { model: '', effort: '' } : {}),
                })
              }
            >
              <option value="reuse">首次新建，返工复用</option>
              <option value="fresh">每轮新建</option>
              <option value="from">复用指定开发节点</option>
            </select>
          </label>
          {n.session === 'from' && (
            <label>
              来源节点
              <select value={n.from} onChange={(e) => update({ ...n, from: e.target.value })}>
                <option value="">选择前置节点</option>
                {flow.nodes
                  .filter((o) => o.kind === 'agent' && o.id !== n.id)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </>
      )}
      {n.kind === 'review' && (
        <>
          <label>
            审查会话
            <select
              value={n.fresh ? 'fresh' : 'reuse'}
              onChange={(e) => update({ ...n, fresh: e.target.value === 'fresh' })}
            >
              <option value="reuse">独立创建，复审复用</option>
              <option value="fresh">每轮独立新建</option>
            </select>
          </label>
          <label>
            审查范围
            <select
              value={n.scope ?? 'requirement'}
              onChange={(e) => update({ ...n, scope: e.target.value as typeof n.scope })}
            >
              <option value="requirement">按需求与审查要求</option>
              <option value="changed">仅前置节点涉及的文件</option>
              <option value="workspace">全部未提交变更</option>
            </select>
          </label>
          {n.scope === 'changed' && (
            <small>提示词会带上前置节点记录的文件路径。无法可靠区分的改动需人工核对。</small>
          )}
          <label>
            最大自动返工次数
            <input
              type="number"
              min="0"
              max="20"
              value={n.maxReworks}
              onChange={(e) =>
                update({
                  ...n,
                  maxReworks: Math.max(0, Math.min(20, Math.trunc(Number(e.target.value)))),
                })
              }
            />
          </label>
          <label>
            阻塞问题等级
            <select
              value={n.threshold}
              onChange={(e) => update({ ...n, threshold: e.target.value as typeof n.threshold })}
            >
              {levels.map((level, i) => (
                <option key={level} value={level}>
                  {levels.slice(0, i + 1).join('、')}
                </option>
              ))}
            </select>
          </label>
          <small>
            审查提示词要求只读。超过上限或格式异常时转人工处理，未接「转人工」出口时在此节点等待。
          </small>
        </>
      )}
      {(n.kind === 'agent' || n.kind === 'review') && (
        <AgentSettings node={n} update={update} catalog={catalog} reload={reload} />
      )}
      {n.kind === 'condition' && <ConditionSettings node={n} flow={flow} update={update} />}
      {isCommand(n) && <CommandSettings node={n} update={update} />}
      {'prompt' in n && (
        <label>
          {n.kind === 'approval' ? '确认说明' : n.kind === 'review' ? '审查要求' : '首次执行提示词'}
          <textarea
            maxLength={8000}
            rows={5}
            value={n.prompt}
            onChange={(e) => update({ ...n, prompt: e.target.value }, 'prompt')}
          />
        </label>
      )}
      {n.kind === 'review' && <Reviewers node={n} update={update} catalog={catalog} reload={reload} />}
      {n.kind === 'agent' && (
        <label>
          再次执行提示词
          <textarea
            maxLength={8000}
            rows={4}
            value={n.again}
            onChange={(e) => update({ ...n, again: e.target.value }, 'again')}
          />
        </label>
      )}
      {'prompt' in n && (
        <details>
          <summary>可用变量</summary>
          <pre>
            {[
              'input.requirement',
              'previous.output',
              'feedback',
              'input.path',
              'input.branch',
              ...flow.nodes.filter((o) => o.id !== n.id).map((o) => o.name + '.output'),
            ]
              .map((x) => '{{' + x + '}}')
              .join('\n')}
          </pre>
        </details>
      )}
      {n.kind === 'start' && <p>启动时传入所选 Worktree 和用户需求。</p>}
      {n.kind === 'end' && <p>停止调度并记录上一节点输出。</p>}
      <div className="ports">
        {outlets[n.kind].map((port) => {
          const link = flow.edges.find((e) => e.source === n.id && e.port === port)
          return (
            <small key={port}>
              {labels[port]} → {flow.nodes.find((o) => o.id === link?.target)?.name ?? '未连接'}
            </small>
          )
        })}
      </div>
    </>
  )
}
