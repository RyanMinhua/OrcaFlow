import { fields, operators, type FlowNode, type Rule } from './flow'
import type { Execution, Run } from './protocol'
import { readReport } from './review'

type Condition = Extract<FlowNode, { kind: 'condition' }>

export function describe(node: Condition, run: Run) {
  return node.rules
    .map((r) => {
      const name = run.flow.nodes.find((n) => n.id === r.source)?.name ?? '上一节点'
      return [
        name,
        fields[r.field],
        r.field === 'json' ? r.path : '',
        operators[r.op],
        ['empty', 'filled'].includes(r.op) ? '' : r.value,
      ]
        .filter(Boolean)
        .join(' ')
    })
    .join(node.mode === 'all' ? '\n并且 ' : '\n或者 ')
}

function readField(step: Execution, rule: Rule): string {
  const { field, path } = rule
  switch (field) {
    case 'output':
      return step.output
    case 'attempt':
      return String(step.attempt)
    case 'exit':
      if (step.exit) return step.exit
      break
    case 'exitCode':
      if (step.command?.code != null) return String(step.command.code)
      break
    case 'verdict':
    case 'issueCount': {
      const report = readReport(step.turns.at(-1)?.output ?? step.output)
      if (report) return field === 'verdict' ? report.verdict : String(report.issues.length)
      break
    }
    case 'json': {
      let value: unknown
      try {
        value = JSON.parse(step.output.trim().replace(/^```(?:json)?\s*\n([\s\S]+)\n```$/i, '$1'))
      } catch {
        throw Error('条件来源不是有效的 JSON')
      }
      for (const key of path.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
          throw Error('找不到 JSON 字段 ' + path)
        value = (value as Record<string, unknown>)[key]
      }
      if (value === null) return ''
      return typeof value === 'object' ? JSON.stringify(value) : String(value)
    }
  }
  throw Error('条件来源没有可用的' + fields[field])
}

function matches(actual: string, { op, value }: Rule) {
  switch (op) {
    case 'eq':
      return actual === value
    case 'ne':
      return actual !== value
    case 'contains':
      return actual.includes(value)
    case 'excludes':
      return !actual.includes(value)
    case 'empty':
      return actual.trim() === ''
    case 'filled':
      return actual.trim() !== ''
  }
  const a = Number(actual),
    b = Number(value)
  if (!actual.trim() || !value.trim() || !Number.isFinite(a) || !Number.isFinite(b))
    throw Error('条件分支无法比较非数值')
  return { gt: a > b, gte: a >= b, lt: a < b, lte: a <= b }[op]
}

export function evaluate(node: Condition, run: Run) {
  const test = (rule: Rule) => {
    const source = run.steps.findLast(
      (s) => s.finishedAt !== undefined && (!rule.source || s.nodeId === rule.source),
    )
    if (!source) throw Error('条件来源尚未执行')
    if ((source.outputTruncated || source.command?.truncated) && ['json', 'output'].includes(rule.field))
      throw Error('命令输出已截断，无法可靠判断条件')
    if (
      ['verdict', 'issueCount'].includes(rule.field) &&
      run.flow.nodes.find((n) => n.id === source.nodeId)?.kind !== 'review'
    )
      throw Error('审查字段只能来自审查节点')
    return matches(readField(source, rule), rule)
  }
  return node.mode === 'all' ? node.rules.every(test) : node.rules.some(test)
}
