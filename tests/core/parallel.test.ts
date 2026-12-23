import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { defaultRule, newNode, type Workflow } from '../../src/flow'
import type { Action, Run } from '../../src/protocol'
import { readReport, mergeReports } from '../../src/review'
import { templates } from '../../src/templates'
import type { Chat, Poll } from '../../src/worker/cli'
import { createRun, Engine, RunCapacityError, type ExecutionTools } from '../../src/worker/engine'

const tree = { id: 'tree', name: 'main', project: 'demo', path: '/demo', branch: 'main' }
const base = { head: 'abcd', branch: 'main', changes: [], total: 0, fingerprint: 'before' }
const issue = {
  severity: 'P1',
  file: 'src/a.ts',
  line: 8,
  description: '重复提交',
  suggestion: '检查回执',
}
const reply = (verdict = 'pass', issues: (typeof issue)[] = [], summary = '已核对') =>
  JSON.stringify({ verdict, summary, issues })
const done = (output = reply()): Poll => ({ done: true, output })
const blocked = (message: string): Poll => ({ done: false, blocked: message })

function flow(development = false) {
  const workflow = templates().find((f) => f.id === (development ? 'quick' : 'audit'))!
  const review = workflow.nodes.find((n) => n.kind === 'review')!
  review.prompt = '公共需求 {{input.requirement}}'
  review.model = 'primary'
  review.skills = ['common-review']
  review.reviewers = [
    {
      name: '性能',
      prompt: '检查性能 {{input.branch}}',
      model: 'perf',
      effort: 'high',
      skills: ['perf'],
    },
  ]
  return { workflow, review }
}

type Survey = (session: string, request: string, input: string) => Poll | Promise<Poll>
function setup(
  source: Workflow | Run,
  poll: Survey = () => done(),
  options: { chat?: Partial<Chat>; tools?: ExecutionTools; save?: (r: Run) => void } = {},
) {
  const run = 'steps' in source ? structuredClone(source) : createRun(source, tree, base, '测试')
  const launches: unknown[] = [],
    bindings: string[] = [],
    polls: string[] = []
  const sends: { session: string; input: string }[] = []
  const saves: Run[] = []
  const chat: Chat = {
    launch: async (_, settings) => 'chat' + launches.push(settings),
    checkBinding: async (_, id) => {
      bindings.push(id)
    },
    send: async (session, input) => 'request' + sends.push({ session, input }),
    poll: async (session, request, input) => {
      polls.push(request)
      return poll(session, request, input)
    },
    ...options.chat,
  }
  const driver = new Engine(
    run,
    chat,
    async (r) => {
      options.save?.(r)
      saves.push(r)
    },
    undefined,
    options.tools,
  )
  const control = (action: Action, feedback = '') =>
    driver.control({ id: run.id, revision: run.revision, action, feedback })
  const until = async (predicate: () => boolean) => {
    for (let i = 0; i < 80; i++) {
      await setImmediate()
      if (predicate()) return
    }
    assert.fail(JSON.stringify(run.events))
  }
  const reach = (status: Run['status']) => until(() => run.status === status)
  return { run, driver, launches, sends, bindings, polls, until, reach, control, saves }
}

test('parallel review starts separate chats before either returns and merges in configured order', async () => {
  const a = Promise.withResolvers<Poll>(),
    b = Promise.withResolvers<Poll>()
  const t = setup(flow().workflow, (id) => (id === 'chat1' ? a.promise : b.promise))
  await t.driver.start()
  await t.until(() => t.polls.length === 2)
  assert.deepEqual(t.launches, [
    { model: 'primary', effort: undefined },
    { model: 'perf', effort: 'high' },
  ])
  assert.deepEqual(
    t.sends.map((s) => s.session),
    ['chat1', 'chat2'],
  )
  assert.ok(t.sends.every((s) => s.input.includes('公共需求 测试') && s.input.includes('只读')))
  assert.match(t.sends[0].input, /\$common-review/)
  assert.doesNotMatch(t.sends[0].input, /检查性能|\$perf/)
  assert.match(t.sends[1].input, /检查性能 main/)
  assert.match(t.sends[1].input, /\$perf/)
  assert.doesNotMatch(t.sends[1].input, /\$common-review/)
  b.resolve(done(reply('pass', [], '第二份')))
  await t.until(() => !!t.run.steps[1].reviewers?.[1].finishedAt)
  assert.equal(t.run.status, 'running')
  a.resolve(done(reply('pass', [], '第一份')))
  await t.reach('completed')
  const step = t.run.steps[1]
  assert.deepEqual(
    step.reviewers?.map((r) => [r.name, r.sessionId, r.turns[0].requestId]),
    [
      ['主审', 'chat1', 'request1'],
      ['性能', 'chat2', 'request2'],
    ],
  )
  assert.match(readReport(step.output)!.summary, /主审.*第一份\n性能.*第二份/)
  assert.equal(t.run.steps[2].output, step.output)
  assert.equal(step.turns[0].output, step.output)
  assert.ok(t.saves.every((r, i) => r.revision === i + 1))
})

test('merge deduplicates by normalized location and description, keeps sources and strongest advice', () => {
  assert.throws(() => mergeReports([], 'P1'), /没有可汇总/)
  const low = { ...issue, file: '.\\src\\a.ts', severity: 'P3', suggestion: '低等级建议' }
  const other = { ...issue, line: 9, severity: 'P2' }
  const reports = [
    { name: '主审', output: reply('pass', [low, low, other]) },
    { name: '性能', output: reply('pass', [issue]) },
  ]
  const result = readReport(JSON.stringify(mergeReports(reports, 'P1')))!
  assert.equal(result.verdict, 'changes_requested')
  assert.deepEqual(result.issues, [
    { ...issue, reviewers: ['主审', '性能'] },
    { ...other, reviewers: ['主审'] },
  ])
  assert.equal(mergeReports(reports, 'P0').verdict, 'pass')
  assert.equal(
    mergeReports([...reports, { name: '兼容', output: reply('manual') }], 'P1').verdict,
    'manual',
  )
})

test('four independent reviewers correct only the two malformed reports in their own chats', async () => {
  const { workflow, review } = flow()
  review.reviewers!.push({ name: '回归', prompt: '复核回归' }, { name: '接口', prompt: '复核契约' })
  const t = setup(workflow, (id, _, input) =>
    ['chat2', 'chat4'].includes(id) && !input.includes('格式修正') ? done('bad') : done(),
  )
  await t.driver.start()
  await t.reach('completed')
  const reviews = t.run.steps[1].reviewers!
  assert.deepEqual(
    reviews.map((r) => r.turns.length),
    [1, 2, 1, 2],
  )
  assert.equal(new Set(reviews.map((r) => r.sessionId)).size, 4)
  assert.deepEqual(t.bindings, ['chat2', 'chat4'])
  assert.equal(t.launches.length, 4)
  assert.equal(t.sends.length, 6)
})

test('one rework carries merged findings to development and reuses only the matching reviewer', async () => {
  for (const fresh of [false, true]) {
    const { workflow, review } = flow(true)
    review.fresh = fresh
    const t = setup(workflow, (id, request) =>
      id === 'chat1'
        ? done('开发完成')
        : request === 'request3'
          ? done(reply('changes_requested', [issue]))
          : done(),
    )
    await t.driver.start()
    await t.reach('completed')
    assert.equal(t.run.reworks.review, 1)
    assert.match(t.sends[3].input, /重复提交/)
    assert.match(t.sends[3].input, /性能/)
    assert.deepEqual(
      t.sends.map((s) => s.session),
      ['chat1', 'chat2', 'chat3', 'chat1', ...(fresh ? ['chat4', 'chat5'] : ['chat2', 'chat3'])],
    )
    assert.deepEqual(t.bindings, fresh ? ['chat1'] : ['chat1', 'chat2', 'chat3'])
  }
})

test('only the malformed reviewer reformats, twice-invalid or manual always routes to a human', async () => {
  for (const output of ['bad', reply('manual')]) {
    const { workflow, review } = flow(true)
    const approve = newNode('approval', 0, 0, 'human')
    workflow.nodes.push(approve)
    workflow.edges.push(
      { source: review.id, target: approve.id, port: 'manual' },
      { source: approve.id, target: 'end', port: 'approve' },
    )
    const t = setup(workflow, (id) =>
      id === 'chat2' ? done(reply('changes_requested', [issue])) : done(output),
    )
    await t.driver.start()
    await t.reach('waiting')
    assert.equal(t.run.current, 'human')
    assert.equal(t.run.reworks.review, undefined)
    assert.equal(t.sends.filter((s) => s.session === 'chat2').length, 1)
    assert.equal(t.sends.filter((s) => s.session === 'chat3').length, output === 'bad' ? 2 : 1)
    const result = readReport(t.run.steps[2].output)!
    assert.equal(result.verdict, 'manual')
    assert.equal(result.issues.length, 1)
    if (output === 'bad') assert.match(result.summary, /格式异常/)
  }
})

test('conditions use the aggregate verdict and deduplicated count after an explicit approval', async () => {
  const { workflow } = flow()
  const node = newNode('condition', 0, 0, 'check')
  assert.ok(node.kind === 'condition')
  node.rules = [
    { ...defaultRule(), field: 'verdict', op: 'eq', value: 'changes_requested' },
    { ...defaultRule(), field: 'issueCount', op: 'eq', value: '1' },
  ]
  workflow.nodes.push(node, newNode('approval', 0, 0, 'wrong'))
  workflow.edges[1].target = 'check'
  workflow.edges.push(
    { source: 'check', port: 'yes', target: 'end' },
    { source: 'check', port: 'no', target: 'wrong' },
    { source: 'wrong', port: 'approve', target: 'end' },
  )
  const t = setup(workflow, () => done(reply('pass', [issue])))
  await t.driver.start()
  await t.reach('waiting')
  assert.match(t.run.gate!, /未通过/)
  await t.control('approve', '保留意见')
  await t.reach('completed')
  assert.equal(t.run.steps[2].exit, 'yes')
})

test('retry drains pending requests, never resends an acknowledged turn and tracks one shared diff', async () => {
  const pending = Promise.withResolvers<Poll>()
  let failed = false,
    before = 0,
    after = 0
  const t = setup(
    flow().workflow,
    (id) => {
      if (id === 'chat1') return pending.promise
      if (!failed) {
        failed = true
        throw Error('disconnected')
      }
      return done()
    },
    {
      tools: {
        track: async () => {
          before++
          return async () => {
            after++
            return { files: [] }
          }
        },
      },
    },
  )
  await t.driver.start()
  await t.until(() => failed)
  assert.equal(t.run.status, 'running')
  pending.resolve(done())
  await t.reach('failed')
  assert.match(t.run.error!, /性能.*disconnected/)
  assert.equal(t.run.steps[1].reviewers?.[1].error, 'disconnected')
  await t.control('retry')
  await t.reach('completed')
  assert.deepEqual(t.polls, ['request1', 'request2', 'request2'])
  assert.equal(t.sends.length, 2)
  assert.equal(t.run.steps[1].reviewers?.[1].error, undefined)
  assert.deepEqual([before, after], [1, 1])
})

test('a missing send receipt and a failed checkpoint cannot cause sibling resends', async () => {
  for (const failSend of [true, false]) {
    let failed = false
    const sent: string[] = []
    const t = setup(flow().workflow, undefined, {
      chat: {
        send: async (session) => {
          sent.push(session)
          if (session === 'chat2' && failSend && !failed) {
            failed = true
            throw Error('no receipt')
          }
          return 'request-' + session
        },
      },
      save: (r) => {
        if (!failSend && !failed && r.steps[1]?.reviewers?.[1].turns[0].requestId) {
          failed = true
          throw Error('storage error')
        }
      },
    })
    await t.driver.start()
    await t.reach('failed')
    assert.equal(t.run.steps[1].reviewers?.[0].turns[0].requestId, 'request-chat1')
    await t.control('retry')
    await t.reach('completed')
    assert.deepEqual(sent, failSend ? ['chat1', 'chat2', 'chat2'] : ['chat1', 'chat2'])
    assert.equal(t.launches.length, 2)
  }
})

test('recovery observes receipts only, then pauses before a successor, correction or missing send', async () => {
  const first = setup(flow().workflow, () => new Promise<Poll>(() => {}))
  await first.driver.start()
  await first.until(() => first.polls.length === 2)
  for (const mode of ['success', 'correct', 'partial']) {
    const snapshot = structuredClone(first.saves.at(-1)!)
    if (mode === 'partial') delete snapshot.steps[1].reviewers![1].turns[0].requestId
    const t = setup(snapshot, (_, request) =>
      done(mode === 'correct' && request === 'request2' ? 'bad' : reply()),
    )
    await t.driver.recover()
    await t.reach(mode === 'partial' ? 'failed' : 'paused')
    assert.equal(t.sends.length, 0)
    assert.equal(t.launches.length, 0)
    assert.deepEqual(t.polls, mode === 'partial' ? ['request1'] : ['request1', 'request2'])
    assert.match(t.run.steps[1].changes?.warning!, /重启/)
    if (mode === 'partial') assert.match(t.run.error!, /性能.*缺少请求回执/)
    assert.equal(t.run.current, mode === 'success' ? 'end' : 'review')
    await t.control(mode === 'partial' ? 'retry' : 'resume')
    await t.reach('completed')
    assert.deepEqual(
      t.sends.map((s) => s.session),
      mode === 'success' ? [] : ['chat2'],
    )
    if (mode === 'correct') assert.match(t.sends[0].input, /格式修正/)
  }
})

test('a failed pause save cannot discard late send acknowledgements or make retry duplicate them', async () => {
  const pending = Promise.withResolvers<void>()
  const sent: string[] = []
  const t = setup(flow().workflow, undefined, {
    chat: {
      send: async (session) => {
        sent.push(session)
        await pending.promise
        return 'accepted-' + session
      },
    },
    save: (r) => {
      if (r.status === 'pausing') throw Error('pause write failed')
    },
  })
  await t.driver.start()
  await t.until(() => sent.length === 2)
  await assert.rejects(t.control('pause'), /pause write failed/)
  assert.equal(t.run.status, 'failed')
  pending.resolve()
  await setImmediate()
  assert.deepEqual(
    t.saves.at(-1)?.steps[1].reviewers?.map((r) => r.turns[0].requestId),
    ['accepted-chat1', 'accepted-chat2'],
  )
  await t.control('retry')
  await t.reach('completed')
  assert.deepEqual(sent, ['chat1', 'chat2'])
})

test('a failed recovery poll never turns a sibling correction into an ambiguous missing receipt', async () => {
  const first = setup(flow().workflow, () => new Promise<Poll>(() => {}))
  await first.driver.start()
  await first.until(() => first.polls.length === 2)
  let failed = false
  const t = setup(first.saves.at(-1)!, (id, _request, input) => {
    if (id === 'chat1' && !input.includes('格式修正')) return done('invalid')
    if (id === 'chat2' && !failed) {
      failed = true
      throw Error('interrupted poll')
    }
    return done()
  })
  await t.driver.recover()
  await t.reach('failed')
  await t.control('retry')
  await t.reach('paused')
  assert.equal(t.sends.length, 0)
  assert.deepEqual(t.polls, ['request1', 'request2', 'request2'])
  await t.control('resume')
  await t.reach('completed')
  assert.deepEqual(
    t.sends.map((s) => s.session),
    ['chat1'],
  )
  assert.match(t.sends[0].input, /格式修正/)
})

test('restoring invalid reviewer bindings never polls, reuses or sends to a foreign chat', async () => {
  const first = setup(flow().workflow, () => new Promise<Poll>(() => {}))
  await first.driver.start()
  await first.until(() => first.polls.length === 2)
  const snapshot = structuredClone(first.saves.at(-1)!)
  snapshot.bindings.review = 'foreign'
  const t = setup(snapshot)
  await t.driver.recover()
  await t.reach('failed')
  assert.match(t.run.error!, /会话/)
  assert.deepEqual([t.launches, t.sends, t.polls], [[], [], []])
})

test('blocked lanes remain visible independently and stop drains both without further sends', async () => {
  const a = Promise.withResolvers<Poll>(),
    b = Promise.withResolvers<Poll>()
  const pending = new Set<string>()
  const t = setup(flow().workflow, (id) => {
    if (pending.has(id)) return id === 'chat1' ? a.promise : b.promise
    pending.add(id)
    return blocked('等待授权')
  })
  await t.driver.start()
  await t.until(() => t.polls.length === 4)
  assert.match(t.run.blocked!, /主审.*性能/)
  await t.control('stop')
  a.resolve(done('bad'))
  await t.until(() => !!t.run.steps[1].reviewers?.[0].finishedAt)
  assert.equal(t.run.status, 'stopping')
  assert.equal(t.run.blocked, '性能 · 等待授权')
  b.resolve(done())
  await t.reach('stopped')
  assert.equal(t.run.blocked, undefined)
  assert.equal(t.run.steps.length, 2)
  assert.equal(t.sends.length, 2)
})

test('pause waits for the review group before advancing and stop during launch sends nothing', async () => {
  const response = Promise.withResolvers<Poll>()
  const a = setup(flow().workflow, () => response.promise)
  await a.driver.start()
  await a.until(() => a.polls.length === 2)
  await a.control('pause')
  assert.equal(a.run.status, 'pausing')
  response.resolve(done())
  await a.reach('paused')
  assert.equal(a.run.current, 'end')
  await a.control('resume')
  await a.reach('completed')
  const gate = Promise.withResolvers<void>()
  let calls = 0
  const b = setup(flow().workflow, undefined, {
    chat: {
      launch: async () => {
        const id = 'session-' + ++calls
        await gate.promise
        return id
      },
    },
  })
  await b.driver.start()
  await b.until(() => calls === 2)
  await b.control('stop')
  gate.resolve()
  await b.reach('stopped')
  assert.equal(b.sends.length, 0)
})

test('colliding launches cannot share a reviewer session with a sibling or a developer', async () => {
  for (const sessions of [
    ['dev', 'same', 'same'],
    ['dev', 'same', 'dev'],
  ]) {
    const t = setup(flow(true).workflow, undefined, { chat: { launch: async () => sessions.shift()! } })
    await t.driver.start()
    await t.reach('failed')
    assert.match(t.run.error!, /会话冲突/)
    assert.equal(t.sends.filter((s) => s.session === 'dev').length, 1)
    assert.ok(t.sends.filter((s) => s.session === 'same').length <= 1)
  }
  const { workflow } = flow()
  workflow.nodes.push(newNode('agent', 0, 0, 'nextDev'))
  workflow.edges[1].target = 'nextDev'
  workflow.edges.push({ source: 'nextDev', port: 'next', target: 'end' })
  const sessions = ['rev1', 'rev2', 'rev2']
  const t = setup(workflow, undefined, { chat: { launch: async () => sessions.shift()! } })
  await t.driver.start()
  await t.reach('failed')
  assert.match(t.run.error!, /会话冲突/)
  assert.equal(t.sends.length, 2)
})

test('unreliable changed-file scope and invalid role input never dispatch a partial review', async () => {
  const { workflow, review } = flow()
  review.scope = 'changed'
  const a = setup(workflow)
  await a.driver.start()
  await a.reach('waiting')
  assert.match(a.run.gate!, /前置节点/)
  assert.equal(a.launches.length, 0)
  review.scope = 'workspace'
  review.reviewers![0].prompt = 'bad\0text'
  const b = setup(workflow)
  await b.driver.start()
  await b.reach('failed')
  assert.match(b.run.error!, /空字符/)
  assert.equal(b.launches.length, 0)
})

test('storage capacity fallback shortens individual reviews and retains all receipts for inspection', async () => {
  const t = setup(flow().workflow, () => done(reply('pass', [], 'x'.repeat(5000))), {
    save: (r) => {
      if (r.steps[1]?.reviewers?.some((review) => review.output.length > 1000))
        throw new RunCapacityError('full')
    },
  })
  await t.driver.start()
  await t.reach('failed')
  assert.equal(t.run.shortened, true)
  assert.equal(t.run.stopRequested, true)
  assert.ok(
    t.saves
      .at(-1)
      ?.steps[1].reviewers?.every(
        (r) => r.output.length < 500 && !!r.turns[0].requestId && r.turns[0].output!.length < 500,
      ),
  )
  await t.control('release')
  assert.equal(t.run.status, 'stopped')
})
