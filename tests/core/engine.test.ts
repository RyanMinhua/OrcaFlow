import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { newNode, validate, type Workflow } from '../../src/flow'
import type { Run, Action } from '../../src/protocol'
import { templates } from '../../src/templates'
import { Engine, createRun } from '../../src/worker/engine'
import { readReport } from '../../src/review'
import type { Chat, Poll } from '../../src/worker/cli'

const tree = { id: 'tree', name: 'main', project: 'test', path: '/project', branch: 'main' }
const base = {
  head: 'abc123',
  branch: 'main',
  changes: [' M existing.ts'],
  total: 1,
  fingerprint: 'before',
}
const requirement = '开发最小示例'
const issue = { severity: 'P1', file: 'a.ts', line: 2, description: '缺少校验', suggestion: '校验参数' }
const pass = JSON.stringify({ verdict: 'pass', summary: '通过', issues: [] })
const fail = JSON.stringify({ verdict: 'changes_requested', summary: '请修改', issues: [issue] })

class FakeChat implements Chat {
  launched = 0
  sends: { id: string; input: string }[] = []
  polls: string[] = []
  constructor(private replies: (string | Error | Promise<Poll> | Poll)[]) {}
  async launch() {
    return 'chat-' + ++this.launched
  }
  async checkBinding() {}
  async send(id: string, input: string) {
    this.sends.push({ id, input })
    return 'req-' + this.sends.length
  }
  async poll(_id: string, request: string): Promise<Poll> {
    this.polls.push(request)
    const next = this.replies.shift()
    if (!next) throw Error('unexpected turn')
    if (next instanceof Error) throw next
    return typeof next === 'string' ? { done: true, output: next } : next
  }
}
function setup(replies: ConstructorParameters<typeof FakeChat>[0], flow: Workflow = templates()[0]) {
  const chat = new FakeChat(replies)
  const run = createRun(flow, tree, base, requirement)
  const saves: Run[] = []
  const driver = new Engine(run, chat, async (state) => {
    saves.push(state)
  })
  async function until(ready: () => boolean) {
    for (let i = 0; i < 100; i++) {
      await setImmediate()
      if (ready()) return
    }
    assert.fail(JSON.stringify(run.events))
  }
  const reach = (status: Run['status']) => until(() => run.status === status)
  const command = (action: Action, feedback = '') =>
    driver.control({ id: run.id, revision: run.revision, action, feedback })
  return { chat, run, saves, driver, until, reach, command }
}
test('snapshot, independent review, original session rework and complete audit trail', async () => {
  const flow = templates()[0]
  const { driver, run, saves, chat, reach } = setup(['draft', fail, 'fixed', pass], flow)
  flow.nodes.splice(0)
  await driver.start()
  await reach('completed')
  assert.deepEqual(
    chat.sends.map((s) => s.id),
    ['chat-1', 'chat-2', 'chat-1', 'chat-2'],
  )
  assert.ok(chat.sends[0].input.includes(requirement))
  assert.match(chat.sends[1].input, /draft/)
  assert.match(chat.sends[1].input, /existing.ts/)
  assert.ok(chat.sends[2].input.includes(fail))
  assert.match(chat.sends[3].input, /fixed/)
  assert.deepEqual(
    run.steps.map((s) => s.exit),
    ['next', 'next', 'rework', 'next', 'pass', undefined],
  )
  assert.equal(run.steps.at(-1)?.output, pass)
  assert.equal(run.reworks.review, 1)
  assert.equal(new Set(chat.polls).size, 4)
  assert.ok(saves.some((s) => s.steps.at(-1)?.status === 'running'))
  assert.ok(saves.every((s, i) => s.revision === i + 1))
  assert.equal(saves[0].steps.length, 0)
})
test('a second task never inherits previous bindings; fresh reviewers start per round', async () => {
  const flow = templates()[0]
  const reviewer = flow.nodes[2]
  if (reviewer.kind === 'review') reviewer.fresh = true
  const a = setup(['a', fail, 'b', pass], flow)
  await a.driver.start()
  await a.reach('completed')
  assert.deepEqual(
    a.chat.sends.map((s) => s.id),
    ['chat-1', 'chat-2', 'chat-1', 'chat-3'],
  )
  assert.deepEqual(createRun(flow, tree, base, 'second').bindings, {})
})
test('max rework, repeated issue, manual retry follows same binding without resetting limit', async () => {
  const flow = templates()[0]
  const review = flow.nodes[2]
  if (review.kind === 'review') review.maxReworks = 1
  const { driver, run, chat, reach, command } = setup(['one', fail, 'two', fail, 'three', pass], flow)
  await driver.start()
  await reach('waiting')
  assert.match(run.gate!, /上限/)
  assert.ok(run.events.some((e) => e.message.includes('连续两轮')))
  assert.equal(chat.sends.length, 4)
  await command('reject', '只修复这一处')
  await reach('completed')
  assert.match(chat.sends[4].input, /只修复这一处/)
  assert.equal(run.reworks.review, 1)
})
test('two invalid responses stay in the same review, never infer success', async () => {
  const { driver, run, chat, reach, command } = setup(['one', '一切通过', '{"verdict":"pass"}'])
  await driver.start()
  await reach('waiting')
  assert.match(run.gate!, /格式异常/)
  assert.equal(run.steps.length, 3)
  assert.equal(run.steps.at(-1)?.turns.length, 2)
  assert.deepEqual(
    chat.sends.map((s) => s.id),
    ['chat-1', 'chat-2', 'chat-2'],
  )
  await command('stop')
  await reach('stopped')
  assert.equal(run.steps.at(-1)?.status, 'cancelled')
})
test('blocking issues override a pass; reformatted valid JSON can pass', async () => {
  const conflict = JSON.stringify({ verdict: 'pass', summary: '矛盾', issues: [issue] })
  const { driver, run, reach } = setup(['one', conflict, 'two', 'bad', '```json\n' + pass + '\n```'])
  await driver.start()
  await reach('completed')
  assert.equal(run.reworks.review, 1)
  assert.equal(run.steps[4].turns.length, 2)
  assert.equal(readReport('通过 ' + pass), null)
  assert.equal(
    readReport(JSON.stringify({ verdict: 'changes_requested', summary: 'why', issues: [] })),
    null,
  )
})
test('approval reject, feedback and stale decisions', async () => {
  const { driver, run, reach, command, chat } = setup(['one', pass, 'two', pass], templates()[1])
  await driver.start()
  await reach('waiting')
  const revision = run.revision
  await command('reject', '需要补充测试')
  await reach('waiting')
  assert.match(chat.sends[2].input, /需要补充测试/)
  await assert.rejects(driver.control({ action: 'approve', revision, id: run.id }), /更新/)
  await command('approve', '验收正确')
  await reach('completed')
  assert.match(run.steps.at(-1)!.output, /验收正确/)
})
test('manual review outlet diverts to approval even if automatic limit is zero', async () => {
  const flow = templates()[1]
  const review = flow.nodes[2]
  if (review.kind === 'review') review.maxReworks = 0
  flow.edges.push({ source: 'review', target: 'approval', port: 'manual' })
  const { driver, run, reach, command } = setup(['one', fail], flow)
  await driver.start()
  await reach('waiting')
  assert.equal(run.current, 'approval')
  assert.equal(run.steps[2].exit, 'manual')
  await command('approve')
  await reach('completed')
})
test('pause is applied between nodes, then resume proceeds', async () => {
  const pending = Promise.withResolvers<Poll>()
  const { driver, run, chat, until, reach, command } = setup([pending.promise, pass])
  await driver.start()
  await until(() => !!chat.polls.length)
  await command('pause')
  assert.equal(run.status, 'pausing')
  pending.resolve({ done: true, output: 'one' })
  await reach('paused')
  assert.equal(chat.sends.length, 1)
  assert.equal(run.current, 'review')
  await command('resume')
  await reach('completed')
})
test('authorization remains pending; stop drains a live request without scheduling next', async () => {
  const pending = Promise.withResolvers<Poll>()
  const { driver, run, chat, reach, command, until } = setup([
    { done: false, blocked: '需要授权' },
    pending.promise,
  ])
  await driver.start()
  await until(() => run.blocked === '需要授权')
  await command('stop')
  assert.equal(run.status, 'stopping')
  pending.resolve({ done: true, output: 'one' })
  await reach('stopped')
  assert.equal(chat.sends.length, 1)
  assert.equal(run.steps.at(-1)?.output, 'one')
})
test('poll error retries original request without a duplicate send', async () => {
  const { driver, run, chat, reach, command } = setup([Error('disconnected'), 'ok', pass])
  await driver.start()
  await reach('failed')
  assert.match(run.error!, /disconnected/)
  await command('retry')
  await reach('completed')
  assert.deepEqual(chat.polls, ['req-1', 'req-1', 'req-2'])
  assert.equal(chat.sends.length, 2)
})
test('a stop survives a poll failure and retry', async () => {
  const pending = Promise.withResolvers<Poll>()
  const { driver, chat, reach, command, until } = setup([pending.promise, 'late answer'])
  await driver.start()
  await until(() => !!chat.polls.length)
  await command('stop')
  pending.reject(Error('disconnect'))
  await reach('failed')
  await command('retry')
  await reach('stopped')
  assert.equal(chat.sends.length, 1)
})
test('invalid forward cycles, disconnected nodes, wrong rework or missing session sources are refused', () => {
  const [flow] = templates()
  assert.deepEqual(validate(flow), [])
  flow.edges[2].target = 'agent'
  assert.match(validate(flow).join(''), /无限循环/)
  flow.edges[2].target = 'end'
  flow.nodes.push(newNode('end', 0, 1, 'orphan'))
  assert.match(validate(flow).join(''), /无法从开始/)
  flow.nodes.pop()
  flow.edges[3].target = 'start'
  assert.match(validate(flow).join(''), /无效连线/)
  flow.edges[3].target = 'agent'
  const agent = flow.nodes[1]
  if (agent.kind === 'agent') {
    agent.session = 'from'
    agent.from = 'review'
  }
  assert.match(validate(flow).join(''), /前置开发/)
  assert.throws(() => createRun(flow, tree, base, 'x'))
})
test('explicit upstream binding works and variables interpolate once', async () => {
  const flow = templates()[0]
  const analysis = newNode('agent', 0, 1, 'analysis')
  flow.nodes.push(analysis)
  flow.edges[0].target = 'analysis'
  flow.edges.push({ source: 'analysis', target: 'agent', port: 'next' })
  const agent = flow.nodes[1]
  if (agent.kind === 'agent') {
    agent.session = 'from'
    agent.from = 'analysis'
    agent.prompt = '依据 {{analysis.output}}'
  }
  const { driver, chat, reach } = setup(['literal {{input.requirement}}', 'done', pass], flow)
  await driver.start()
  await reach('completed')
  assert.equal(chat.sends[0].id, chat.sends[1].id)
  assert.match(chat.sends[1].input, /literal \{\{input.requirement\}\}/)
})
