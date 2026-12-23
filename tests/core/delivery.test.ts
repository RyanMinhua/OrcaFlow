import test from 'node:test'
import assert from 'node:assert/strict'
import { newNode } from '../../src/flow'
import { delivery, markdown, commandResult } from '../../src/delivery'
import type { Execution } from '../../src/protocol'
import { templates } from '../../src/templates'
import { createRun } from '../../src/worker/engine'
import { state } from '../host'

function fixture() {
  const run = createRun(
    templates()[1],
    { id: 't', name: 'main', path: 'C:\\private', branch: 'main', project: 'internal' },
    state,
    '内部工单 #123',
  )
  run.flow.nodes.push(newNode('test', 0, 0, 'test'), newNode('command', 0, 0, 'cmd'))
  run.status = 'completed'
  const step = (nodeId: string, output: string, patch: Partial<Execution> = {}) => {
    const item: Execution = {
      nodeId,
      status: 'success',
      output,
      turns: [{ input: '私人提示', output, requestId: 'secret-request' }],
      startedAt: 1,
      finishedAt: 2,
      sessionId: 'secret-session',
      attempt: run.steps.filter((s) => s.nodeId === nodeId).length + 1,
      ...patch,
    }
    run.steps.push(item)
    return item
  }
  return { run, step }
}
const result = { code: 0, timedOut: false, aborted: false, truncated: false }
const issue = {
  severity: 'P1',
  file: '/private/file',
  line: 22,
  description: '敏感信息',
  suggestion: '核对',
}
const blocking = JSON.stringify({ verdict: 'pass', summary: '私人审查意见', issues: [issue] })
const pass = JSON.stringify({ verdict: 'pass', summary: '复审意见', issues: [] })

test('review evidence respects threshold, reviewer attribution and human overrides', () => {
  const { run, step } = fixture()
  step('agent', '开发完成')
  step('review', blocking, { exit: 'rework', status: 'rework' })
  step('agent', '已修改')
  step('review', blocking, {
    exit: 'pass',
    manualDecision: true,
    output: blocking + '\n\n人工意见：同意',
    reviewers: [
      { name: '主审', output: pass, turns: [], startedAt: 1, finishedAt: 2 },
      { name: '回归', output: blocking, turns: [], startedAt: 1, finishedAt: 2 },
    ],
  })
  const d = delivery(run)
  assert.equal(d.reworks, 1)
  assert.equal(d.reviews[1].label, '需返工')
  assert.equal(d.reviews[1].decision, '人工接受')
  assert.deepEqual(
    d.reviews[1].reviewers?.map((r) => r.label),
    ['通过', '需返工'],
  )
  assert.match(markdown(run, ['reviews']), /需返工 · 1 个问题 · 人工接受/)
})

test('do not promote a model claim, inherited record, stale result or arbitrary command to a verified test', () => {
  const { run, step } = fixture()
  step('review', blocking, { exit: 'rework' })
  step('test', 'old', { command: result })
  run.inherited = { id: 'previous', count: 2 }
  step('agent', '所有测试都通过了')
  step('cmd', 'npm test', { command: result })
  const d = delivery(run)
  assert.equal(d.reworks, 0)
  assert.equal(d.reviews.length, 0)
  assert.equal(d.tests.length, 0)
  assert.match(d.notices.join(' '), /本次没有测试/)
  step('test', 'ok', { command: result })
  step('review', 'broken', { exit: 'manual' })
  step('approval', '退回', { exit: 'reject', manualDecision: true })
  step('agent', '补测结束')
  const newer = delivery(run)
  assert.ok(newer.tests[0].stale)
  assert.equal(newer.returns, 1)
  assert.match(newer.notices.join(' '), /未重新执行测试/)
  assert.equal(newer.reviews[0].label, '无有效结论')
  assert.ok(newer.reviews[0].stale)
})
test('command status and incomplete outcomes survive stopped and shortened runs', () => {
  const { run, step } = fixture()
  run.status = 'stopped'
  run.shortened = true
  step('test', 'failure', { command: { ...result, code: 2, truncated: true }, status: 'nonzero' })
  step('test', '', { command: { ...result, code: null, timedOut: true }, status: 'failed' })
  step('test', '', { status: 'cancelled' })
  step('review', pass, { status: 'cancelled' })
  assert.equal(delivery(run).reviews[0].passed, false)
  assert.deepEqual(
    delivery(run).tests.map((c) => [c.label, c.ok]),
    [
      ['退出码 2', false],
      ['命令超时', false],
      ['无退出记录', false],
    ],
  )
  assert.equal(commandResult({ ...result, aborted: true }), '命令已终止')
  const text = markdown(run, ['tests'])
  for (const label of ['未回滚', '记录已缩短', '输出已截断', '命令超时', '退出码 2'])
    assert.ok(text.includes(label))
})
test('default Markdown contains generated facts only, and text sections are independent opt-ins', () => {
  const { run, step } = fixture()
  run.flow.nodes.forEach((n) => (n.name = '保密节点名'))
  step('agent', '开发自述')
  step('review', blocking)
  step('test', 'secret command output', { command: result })
  const text = markdown(run, ['tests', 'reviews'])
  assert.doesNotMatch(text, /工单|保密|私人|敏感|开发自述|private|secret|internal|#123/)
  assert.match(text, /退出码 0/)
  assert.match(text, /需返工/)
  const opt = markdown(run, ['agent', 'comments', 'reviews'])
  assert.match(opt, /私人审查意见/)
  assert.match(opt, /开发自述/)
  assert.doesNotMatch(opt, /工单|secret|退出码/)
  assert.match(markdown(run, ['requirement'], true), /模拟体验[\s\S]*内部工单/)
})
