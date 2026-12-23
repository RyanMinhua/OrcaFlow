import { validate, workflowSchema, type FlowNode, type Link, type Workflow } from './flow'

// Expand at launch, not when saving. A running task owns a complete, immutable graph,
// including the commands it was authorized to run and the branches of every nested call.
export function compileFlow(root: Workflow, library: Workflow[]) {
  const errors = validate(root)
  if (errors.length) throw Error(errors[0])
  if (!root.nodes.some((n) => n.kind === 'subflow')) return { flow: root, dependencies: '' }
  const templates = new Map(library.map((f) => [f.id, f]))
  const versions = new Map<string, number>()
  const reserved = new Set(root.nodes.map((n) => n.id))
  const nodes: FlowNode[] = []
  const edges: Link[] = []
  let seq = 0
  function allocate() {
    while (reserved.has('sf' + seq)) seq++
    return 'sf' + seq++
  }
  function emit(n: FlowNode) {
    if (nodes.length >= 60) throw Error('展开子流程后不能超过 60 个节点')
    nodes.push(n)
  }
  function expand(
    flow: Workflow,
    stack: string[],
    call?: { enter: string; exit: string; label: string },
  ) {
    const ids = new Map<string, string>()
    for (const n of flow.nodes) {
      const id = !call
        ? n.id
        : n.kind === 'start'
          ? call.enter
          : n.kind === 'end'
            ? call.exit
            : allocate()
      ids.set(n.id, id)
    }
    const entry = new Map(ids)
    const rewrite = (prompt: string) =>
      prompt.replace(/\{\{\s*([^{}]+?)\.output\s*\}\}/g, (text, key: string) => {
        if (key === 'previous') return text
        // Resolve locally before expansion. A missing child reference must never
        // bind to a similarly named node in the parent or a sibling invocation.
        const source = flow.nodes.find((n) => n.id === key) ?? flow.nodes.find((n) => n.name === key)
        if (!source) throw Error('「' + flow.name + '」找不到输出变量 ' + key + '.output')
        return '{{' + ids.get(source.id) + '.output}}'
      })
    for (const n of flow.nodes) {
      if (call && (n.kind === 'start' || n.kind === 'end')) continue
      const id = ids.get(n.id)!
      const name = call ? (call.label.slice(0, 18) + ' / ' + n.name).slice(0, 64) : n.name
      if (n.kind === 'subflow') {
        const child = templates.get(n.flowId)
        if (stack.includes(n.flowId)) throw Error('「' + name + '」循环引用了上层流程')
        if (!child) throw Error('「' + name + '」引用的流程不存在，请重新选择')
        const problem = validate(child)[0]
        if (problem) throw Error('子流程「' + child.name + '」不可用：' + problem)
        versions.set(child.id, child.version)
        const enter = allocate()
        entry.set(n.id, enter)
        const label = n.name === '子流程' ? child.name : n.name
        emit({
          ...n,
          id: enter,
          name: ('进入 · ' + label).slice(0, 64),
          boundary: 'enter',
          refVersion: child.version,
        })
        expand(child, [...stack, child.id], { enter, exit: id, label })
        emit({ ...n, id, name, boundary: 'return', refVersion: child.version })
        continue
      }
      const copy = { ...n, id, name }
      if ('prompt' in copy) copy.prompt = rewrite(copy.prompt)
      if (copy.kind === 'agent') {
        copy.again = rewrite(copy.again)
        if (copy.session === 'from') copy.from = ids.get(copy.from)!
      }
      if (copy.kind === 'condition') {
        copy.rules = copy.rules.map((r) => ({ ...r, source: r.source ? ids.get(r.source)! : '' }))
      }
      if (copy.kind === 'review' && copy.reviewers) {
        copy.reviewers = copy.reviewers.map((r) => ({ ...r, prompt: rewrite(r.prompt) }))
      }
      emit(copy)
    }
    for (const e of flow.edges)
      edges.push({ ...e, source: ids.get(e.source)!, target: entry.get(e.target)! })
  }
  expand(root, [root.id])
  const result = workflowSchema.safeParse({ ...root, nodes, edges })
  if (!result.success) throw Error('展开子流程后内容超出限制，请缩短提示词或精简流程')
  const problem = validate(result.data)[0]
  if (problem) throw Error(problem)
  return { flow: result.data, dependencies: JSON.stringify([...versions]) }
}

export function flowProblems(flow: Workflow, library: Workflow[]) {
  const errors = validate(flow)
  if (errors.length || !flow.nodes.some((n) => n.kind === 'subflow')) return errors
  try {
    compileFlow(flow, library)
    return []
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)]
  }
}
