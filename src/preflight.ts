import type { AgentNode, Workflow } from './flow'
import type { Catalog } from './protocol'

// Check the compiled snapshot, including conditional paths and expanded subflows.
export function preflight(flow: Workflow, catalog?: Catalog) {
  const rows: { name: string; settings: string; warnings: string[] }[] = []
  let needsCatalog = false
  function check(
    name: string,
    { model, effort, skills = [] }: Pick<AgentNode, 'model' | 'effort' | 'skills'>,
    source?: string,
  ) {
    const warnings: string[] = []
    const settings = [source ? '沿用「' + source + '」的模型和思考强度' : model || 'Orca 默认模型']
    if (!source && effort) settings.push(effort)
    if (skills.length) settings.push(skills.map((s) => '$' + s).join(' '))
    if ((!source && model) || skills.length) needsCatalog = true
    if (catalog) {
      if (!source && model) {
        const match = catalog.models.find((m) => m.id === model)
        if (!match) warnings.push('未在本机目录中查到模型 ' + model)
        else if (effort && !match.efforts.includes(effort))
          warnings.push('模型目录未列出思考强度 ' + effort)
      }
      const missing = skills.filter((s) => !catalog.skills.some((item) => item.name === s))
      if (missing.length)
        warnings.push('本机目录未列出 Skill ' + missing.join('、') + '，请在项目中核对')
    }
    rows.push({ name, settings: settings.join(' · '), warnings })
  }
  for (const node of flow.nodes) {
    if (node.kind === 'agent') {
      const source = node.session === 'from' ? flow.nodes.find((n) => n.id === node.from) : undefined
      check(node.name, node, source?.name)
    } else if (node.kind === 'review') {
      check(node.reviewers?.length ? node.name + ' / 主审' : node.name, node)
      for (const reviewer of node.reviewers ?? []) check(node.name + ' / ' + reviewer.name, reviewer)
    }
  }
  return { rows, needsCatalog }
}
