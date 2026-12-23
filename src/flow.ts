import { z } from 'zod'

export const kinds = [
  'start',
  'agent',
  'review',
  'approval',
  'condition',
  'subflow',
  'command',
  'test',
  'end',
] as const
export type Kind = (typeof kinds)[number]
export const titles = {
  start: '开始',
  agent: 'Codex 开发',
  review: '独立审查',
  approval: '人工确认',
  condition: '条件分支',
  subflow: '子流程',
  command: '自定义命令',
  test: '运行测试',
  end: '结束',
}
export const outlets = {
  start: ['next'],
  agent: ['next'],
  review: ['pass', 'rework', 'manual'],
  approval: ['approve', 'reject'],
  condition: ['yes', 'no'],
  subflow: ['next'],
  command: ['next'],
  test: ['next'],
  end: [],
} as const
export const labels = {
  next: '下一步',
  pass: '通过',
  rework: '返工',
  manual: '转人工',
  approve: '同意',
  reject: '退回',
  yes: '满足',
  no: '否则',
}
export const fields = {
  output: '完整输出',
  exitCode: '命令退出码',
  verdict: '审查结论',
  issueCount: '审查问题数',
  exit: '出口标识',
  attempt: '执行轮次',
  json: 'JSON 字段',
}
export const operators = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  excludes: '不包含',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  empty: '为空',
  filled: '非空',
}
export const validSkill = /^[\w.-]+(?::[\w.-]+)?$/
const launchSettings = {
  model: z
    .string()
    .max(128)
    .regex(/^[\w./:-]*$/)
    .optional(),
  effort: z
    .string()
    .max(32)
    .regex(/^[\w-]*$/)
    .optional(),
  skills: z.array(z.string().max(128).regex(validSkill)).max(20).optional(),
}
const rule = z.object({
  source: z.string().max(64),
  field: z.enum(Object.keys(fields) as (keyof typeof fields)[]),
  path: z.string().max(128),
  op: z.enum(Object.keys(operators) as (keyof typeof operators)[]),
  value: z.string().max(512),
})
export type Rule = z.infer<typeof rule>
export const defaultRule = (): Rule => ({
  source: '',
  field: 'output',
  path: '',
  op: 'filled',
  value: '',
})
export const levels = ['P0', 'P1', 'P2', 'P3'] as const
const id = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s))
const name = z.string().trim().min(1).max(64)
const prompt = z.string().max(8000)
const base = z.object({ id, name, x: z.number().finite(), y: z.number().finite() })
const nodeSchema = z.discriminatedUnion('kind', [
  base.extend({ kind: z.literal('start') }),
  base.extend({ kind: z.literal('end') }),
  base.extend({
    kind: z.literal('agent'),
    ...launchSettings,
    prompt,
    again: prompt,
    session: z.enum(['reuse', 'fresh', 'from']),
    from: z.string().max(64),
  }),
  base.extend({
    kind: z.literal('review'),
    ...launchSettings,
    reviewers: z
      .array(z.object({ ...launchSettings, name: z.string().trim().max(64), prompt }))
      .max(3)
      .optional(),
    scope: z.enum(['requirement', 'workspace', 'changed']).optional(),
    prompt,
    fresh: z.boolean(),
    maxReworks: z.int().min(0).max(20),
    threshold: z.enum(levels),
  }),
  base.extend({ kind: z.literal('approval'), prompt }),
  base.extend({
    kind: z.literal('subflow'),
    flowId: z.string().max(64),
    // Only present in the expanded snapshot of a run.
    boundary: z.enum(['enter', 'return']).optional(),
    refVersion: z.int().nonnegative().optional(),
  }),
  base.extend({
    kind: z.literal('condition'),
    mode: z.enum(['all', 'any']),
    rules: z.array(rule).min(1).max(12),
  }),
  base.extend({
    kind: z.enum(['command', 'test']),
    command: z.string().max(8000),
    timeout: z.int().min(1).max(86400),
    onFailure: z.enum(['stop', 'branch']),
  }),
])
const edgeSchema = z.object({
  source: id,
  target: id,
  port: z.enum(['next', 'pass', 'rework', 'manual', 'approve', 'reject', 'yes', 'no']),
})
export const workflowSchema = z.object({
  id,
  version: z.int().nonnegative(),
  name,
  description: z.string().max(240),
  nodes: z.array(nodeSchema).max(60),
  edges: z.array(edgeSchema).max(180),
})
export type FlowNode = z.infer<typeof nodeSchema>
export type AgentNode = Extract<FlowNode, { kind: 'agent' | 'review' }>
export type CommandNode = Extract<FlowNode, { kind: 'command' | 'test' }>
export const isCommand = (node: FlowNode): node is CommandNode =>
  node.kind === 'command' || node.kind === 'test'
export type Link = z.infer<typeof edgeSchema>
export type Port = Link['port']
export type Workflow = z.infer<typeof workflowSchema>
export const uid = () => 'n' + crypto.randomUUID()
export function newNode(kind: Kind, x: number, y: number, id = uid()): FlowNode {
  const common = { id, name: titles[kind], x, y }
  switch (kind) {
    case 'agent':
      return {
        ...common,
        kind,
        session: 'reuse',
        from: '',
        prompt: '请根据以下需求完成开发，执行相关测试，汇总修改与验证结果。\n\n{{input.requirement}}',
        again: '请根据本轮反馈继续修改，重新验证并逐条说明处理结果。\n\n{{feedback}}',
      }
    case 'review':
      return {
        ...common,
        kind,
        fresh: false,
        maxReworks: 3,
        threshold: 'P1',
        prompt:
          '检查需求是否满足，重点关注功能错误、回归风险和缺少的测试。复审时重新读取文件并核实上轮问题。',
      }
    case 'approval':
      return { ...common, kind, prompt: '请核对上一节点的输出，决定是否继续。' }
    case 'subflow':
      return { ...common, kind, flowId: '' }
    case 'command':
    case 'test':
      return { ...common, kind, command: '', timeout: kind === 'test' ? 900 : 300, onFailure: 'stop' }
    case 'condition':
      return { ...common, kind, mode: 'all', rules: [defaultRule()] }
    default:
      return { ...common, kind }
  }
}

export function blankFlow(): Workflow {
  return {
    id: uid(),
    version: 0,
    name: '未命名流程',
    description: '',
    nodes: [newNode('start', 0, 0, 'start'), newNode('end', 0, 432, 'end')],
    edges: [],
  }
}

export function target(flow: Workflow, source: string, port: Port) {
  return flow.edges.find((e) => e.source === source && e.port === port)?.target
}

export function canConnect(from: FlowNode, to: FlowNode, port: Port) {
  if (
    from.id === to.id ||
    to.kind === 'start' ||
    !(outlets[from.kind] as readonly string[]).includes(port)
  )
    return false
  if (port === 'rework') return to.kind === 'agent'
  if (port === 'manual') return to.kind === 'approval'
  if (port === 'reject') return to.kind === 'agent' || to.kind === 'review'
  return true
}

// Review rework and manual rejection are the only permitted back edges.
export function validate(flow: Workflow): string[] {
  const errors: string[] = []
  const byId = new Map(flow.nodes.map((n) => [n.id, n]))
  const starts = flow.nodes.filter((n) => n.kind === 'start')
  if (starts.length !== 1) errors.push('请保留一个开始节点')
  if (!flow.nodes.some((n) => n.kind === 'end')) errors.push('请添加结束节点')
  if (byId.size !== flow.nodes.length) errors.push('节点 ID 重复')
  if (!flow.name.trim()) errors.push('请填写流程名称')
  const occupied = new Set<string>()
  for (const { source, target: to, port } of flow.edges) {
    const a = byId.get(source),
      b = byId.get(to)
    if (!a || !b || !canConnect(a, b, port))
      errors.push('无效连线：' + (a?.name ?? source) + ' → ' + (b?.name ?? to))
    if (occupied.has(source + ':' + port)) errors.push('同一出口只能连接一个节点')
    occupied.add(source + ':' + port)
  }
  for (const n of flow.nodes) {
    const primary = outlets[n.kind][0]
    if (!n.name.trim()) errors.push('请填写节点名称')
    if (primary && !target(flow, n.id, primary))
      errors.push('请连接「' + n.name + '」的' + labels[primary] + '出口')
    if (n.kind === 'agent' && !n.prompt.trim()) errors.push('请填写「' + n.name + '」的提示词')
    if (n.kind === 'subflow' && !n.flowId) errors.push('请为「' + n.name + '」选择流程模板')
    if (n.kind === 'review' && n.reviewers?.length) {
      const names = new Set(['主审'])
      for (const reviewer of n.reviewers) {
        const name = reviewer.name.trim()
        if (!name || names.has(name)) errors.push('「' + n.name + '」的审查者名称不能为空或重复')
        if (!reviewer.prompt.trim()) errors.push('请填写「' + (name || '审查者') + '」的审查重点')
        if (reviewer.effort && !reviewer.model) errors.push('「' + name + '」指定思考强度前需要选择模型')
        names.add(name)
      }
    }
    if (n.kind === 'agent' || n.kind === 'review') {
      if (n.effort && !n.model) errors.push('「' + n.name + '」指定思考强度前需要选择模型')
      if (n.kind === 'agent' && n.session === 'from' && (n.model || n.effort))
        errors.push('「' + n.name + '」复用前置会话时只能沿用其模型和思考强度')
    }
    if (isCommand(n)) {
      if (!n.command.trim() || /[\r\n\0]/.test(n.command))
        errors.push('请为「' + n.name + '」填写单行命令')
      if (n.onFailure === 'branch' && byId.get(target(flow, n.id, 'next') ?? '')?.kind !== 'condition')
        errors.push('「' + n.name + '」非零退出时需要连接条件分支')
    }
    if (n.kind === 'condition') {
      if (!target(flow, n.id, 'no')) errors.push('请连接「' + n.name + '」的否则出口')
      for (const r of n.rules) {
        if (r.field === 'json' && !/^[\w-]+(?:\.[\w-]+)*$/.test(r.path))
          errors.push('请为「' + n.name + '」填写有效的 JSON 路径')
        if (
          ['gt', 'gte', 'lt', 'lte'].includes(r.op) &&
          (!r.value.trim() || !Number.isFinite(Number(r.value)))
        )
          errors.push('「' + n.name + '」的大小比较需要数值')
        if (!['empty', 'filled'].includes(r.op) && !r.value.length)
          errors.push('请填写「' + n.name + '」的比较值')
      }
    }
    if (n.kind === 'review' && n.maxReworks > 0 && !target(flow, n.id, 'rework'))
      errors.push('请将「' + n.name + '」的返工出口连接到开发节点，或将上限设为 0')
  }
  if (errors.length) return errors
  const reachable = (skip?: string) => {
    const visited = new Set<string>()
    const visit = (id: string) => {
      if (id === skip || visited.has(id)) return
      visited.add(id)
      flow.edges.filter((e) => e.source === id).forEach((e) => visit(e.target))
    }
    visit(starts[0].id)
    return visited
  }
  const visited = reachable()
  const checking = new Set<string>()
  const checked = new Set<string>()
  function cyclic(id: string): boolean {
    if (checked.has(id)) return false
    if (checking.has(id)) return true
    checking.add(id)
    for (const e of flow.edges)
      if (e.source === id && e.port !== 'rework' && e.port !== 'reject' && cyclic(e.target)) return true
    checking.delete(id)
    checked.add(id)
    return false
  }
  for (const n of flow.nodes) {
    if (!visited.has(n.id)) errors.push('「' + n.name + '」无法从开始节点到达')
    if (cyclic(n.id)) return [...errors, '存在无限循环，请通过返工或人工退回出口回连']
    if (n.kind === 'condition') {
      for (const r of n.rules) {
        if (!r.source) {
          const sources = flow.edges.filter((e) => e.target === n.id).map((e) => byId.get(e.source)!)
          if (r.field === 'exitCode' && sources.some((s) => !isCommand(s)))
            errors.push('「' + n.name + '」的退出码只能来自命令或测试节点')
          if (['verdict', 'issueCount'].includes(r.field) && sources.some((s) => s.kind !== 'review'))
            errors.push('「' + n.name + '」的审查字段只能来自审查节点')
          continue
        }
        const source = byId.get(r.source)
        if (!source || source === n || reachable(r.source).has(n.id))
          errors.push('「' + n.name + '」只能引用必经的前置节点')
        else if (r.field === 'exitCode' && !isCommand(source))
          errors.push('「' + n.name + '」的退出码只能来自命令或测试节点')
        else if (['verdict', 'issueCount'].includes(r.field) && source.kind !== 'review')
          errors.push('「' + n.name + '」的审查字段只能来自审查节点')
      }
    }
    if (n.kind === 'agent' && n.session === 'from') {
      if (n.from === n.id || byId.get(n.from)?.kind !== 'agent' || reachable(n.from).has(n.id))
        errors.push('「' + n.name + '」只能复用必经的前置开发会话')
    }
    if (n.kind === 'review') {
      const back = target(flow, n.id, 'rework')
      if (back && reachable(back).has(n.id)) errors.push('「' + n.name + '」应回连到必经的开发节点')
    }
  }
  return errors
}
