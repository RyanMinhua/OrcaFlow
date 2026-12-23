import { z } from 'zod'
import { uid, workflowSchema, type Workflow } from './flow'
import { compileFlow } from './subflows'

// The first flow is the entry point. Resolve references inside this file only.
const schema = z.strictObject({
  format: z.literal('orca-flow'),
  version: z.literal(1),
  flows: z.array(workflowSchema).min(1).max(60),
})
export type TemplateFile = z.infer<typeof schema>
export const maxFileBytes = 1024 * 1024

// The storage schema tolerates old, unknown fields. A portable file must not
// smuggle extra settings (such as grants or run data) past the preview.
function checkKeys(value: unknown, clean: unknown) {
  if (!value || typeof value !== 'object' || !clean || typeof clean !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (!Object.hasOwn(clean, key)) throw Error('模板包含不支持的字段：' + key.slice(0, 64))
    checkKeys(child, Reflect.get(clean, key))
  }
}

function collect(root: Workflow, library: Workflow[]) {
  const byId = new Map(library.map((flow) => [flow.id, flow]))
  const included = new Map<string, Workflow>()
  function visit(flow: Workflow) {
    if (included.has(flow.id)) return
    if (included.size >= 60) throw Error('子流程过多')
    included.set(flow.id, flow)
    for (const node of flow.nodes) {
      if (node.kind !== 'subflow') continue
      if (node.boundary || node.refVersion !== undefined) throw Error('不能使用任务快照代替模板')
      const child = byId.get(node.flowId)
      if (!child) throw Error('缺少子流程「' + node.name + '」，请重新导出完整模板')
      visit(child)
    }
  }
  visit(root)
  const flows = [...included.values()]
  compileFlow(root, flows)
  return flows
}

export function parseTemplate(text: string): TemplateFile {
  if (text.length > maxFileBytes || new TextEncoder().encode(text).length > maxFileBytes)
    throw Error('模板文件不能超过 1 MiB')
  let input: unknown
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法读取 JSON，请选择完整的 .orcaflow 文件或粘贴文件内容')
  }
  const result = schema.safeParse(input)
  if (!result.success) throw Error('模板格式或版本不受支持，请使用 Orca Flow 导出的 v1 文件')
  checkKeys(input, result.data)
  const { flows } = result.data
  if (new Set(flows.map((f) => f.id)).size !== flows.length) throw Error('模板 ID 重复')
  if (collect(flows[0], flows).length !== flows.length) throw Error('文件包含主流程未引用的模板')
  return result.data
}

export function exportTemplate(root: Workflow, library: Workflow[]) {
  const flows = collect(root, library).map((flow) => workflowSchema.parse(flow))
  const text = JSON.stringify({ format: 'orca-flow', version: 1, flows }, null, 2) + '\n'
  if (new TextEncoder().encode(text).length > maxFileBytes) throw Error('模板文件不能超过 1 MiB')
  return text
}

export function importCopies(file: TemplateFile, library: Workflow[]): Workflow[] {
  const names = new Set(library.map((f) => f.name))
  const ids = new Map(file.flows.map((flow) => [flow.id, uid()]))
  return file.flows.map((flow) => {
    let name = flow.name
    for (let i = 1; names.has(name); i++) {
      const suffix = i === 1 ? '（导入）' : '（导入 ' + i + '）'
      name = flow.name.slice(0, 64 - suffix.length) + suffix
    }
    names.add(name)
    return {
      ...flow,
      id: ids.get(flow.id)!,
      name,
      version: 1,
      nodes: flow.nodes.map((n) => (n.kind === 'subflow' ? { ...n, flowId: ids.get(n.flowId)! } : n)),
    }
  })
}
