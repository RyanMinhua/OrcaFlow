import { z } from 'zod'
import { levels } from './flow'

const issue = z.object({
  severity: z.enum(levels),
  file: z.string().trim().min(1),
  line: z.number().int().nonnegative(),
  description: z.string().trim().min(1),
  suggestion: z.string().trim().min(1),
  reviewers: z.array(z.string()).optional(),
})
const report = z.object({
  verdict: z.enum(['pass', 'changes_requested', 'manual']),
  summary: z.string().trim().min(1),
  issues: z.array(issue),
})
export function readReport(raw: string) {
  try {
    const value = report.parse(
      JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]+)\n```$/i, '$1')),
    )
    if (value.verdict === 'changes_requested' && !value.issues.length) return null
    return value
  } catch {
    return null
  }
}

type Report = z.infer<typeof report>
type Severity = (typeof levels)[number]
export const blockingIssues = (result: Report, threshold: Severity) =>
  result.issues.some((i) => levels.indexOf(i.severity) <= levels.indexOf(threshold))
export const effectiveVerdict = (result: Report, threshold: Severity) =>
  result.verdict === 'pass' && blockingIssues(result, threshold) ? 'changes_requested' : result.verdict

// Merge in configured order, independently of the order in which sessions replied.
// The source is always the actual session's role, never a claim in a model's JSON.
export function mergeReports(reviews: { name: string; output: string }[], threshold: Severity): Report {
  if (!reviews.length) throw Error('没有可汇总的审查结果')
  const issues = new Map<string, z.infer<typeof issue> & { reviewers: string[] }>()
  const summaries: string[] = []
  const labels = { pass: '通过', changes_requested: '需返工', manual: '需人工判断' }
  let manual = false
  let changes = false
  for (const { name, output } of reviews) {
    const result = readReport(output)
    if (!result) {
      summaries.push(name + ' · 两次格式异常，需人工判断')
      manual = true
      continue
    }
    const verdict = effectiveVerdict(result, threshold)
    summaries.push(name + ' · ' + labels[verdict] + '：' + result.summary)
    manual ||= verdict === 'manual'
    changes ||= verdict === 'changes_requested'
    for (const finding of result.issues) {
      const file = finding.file.replaceAll('\\', '/').replace(/^\.\//, '').trim() || finding.file
      const key = JSON.stringify([file, finding.line, finding.description.replace(/\s+/g, ' ')])
      const prior = issues.get(key)
      if (!prior) {
        issues.set(key, { ...finding, file, reviewers: [name] })
        continue
      }
      if (!prior.reviewers.includes(name)) prior.reviewers.push(name)
      if (levels.indexOf(finding.severity) < levels.indexOf(prior.severity)) {
        prior.severity = finding.severity
        prior.suggestion = finding.suggestion
      }
    }
  }
  return {
    verdict: manual ? 'manual' : changes ? 'changes_requested' : 'pass',
    summary: summaries.join('\n'),
    issues: [...issues.values()],
  }
}
