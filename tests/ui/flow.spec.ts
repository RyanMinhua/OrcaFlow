import { test, expect, type Page, type Locator } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { sendDraft, receiveDraft } from '../../src/worker/dispatch'
import { parseDraft } from '../../src/dispatch'
import { host } from '../host'
import type { Poll } from '../../src/worker/cli'
import { blankFlow, newNode } from '../../src/flow'

const url = pathToFileURL(resolve('dist/index.html')).href
const errors: string[] = []
const pass = JSON.stringify({ verdict: 'pass', summary: '确认通过', issues: [] })
const fail = JSON.stringify({
  verdict: 'changes_requested',
  summary: '错误',
  issues: [
    { severity: 'P1', file: 'example.ts', line: 1, description: '修复计算', suggestion: '更改结果' },
  ],
})
async function open(
  page: Page,
  replies: (string | Promise<Poll>)[] = [],
  dark = false,
  tools: Parameters<typeof host>[3] = {},
  documentText = '',
) {
  errors.length = 0
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) errors.push(m.text())
  })
  const request = host(
    {
      launch: async () => crypto.randomUUID(),
      checkBinding: async () => {},
      send: async () => crypto.randomUUID(),
      poll: async () => {
        const v = replies.shift()
        if (!v) throw Error('unexpected call')
        return typeof v === 'string' ? { done: true, output: v } : v
      },
    },
    () => {
      void page.evaluate(() => window.dispatchEvent(new Event('updated'))).catch(() => {})
    },
    undefined,
    tools,
  )
  await page.exposeFunction('sendToHost', request)
  await page.addInitScript(
    ({ dark, documentText }) => {
      const win = window as unknown as { sendToHost: (...args: unknown[]) => Promise<unknown> }
      Object.assign(window, {
        orca: {
          document: { get: async () => ({ content: { kind: 'text', text: documentText } }) },
          plugin: {
            request: (name: string, payload?: unknown) => win.sendToHost(name, payload),
            on: (_: string, fn: () => void) => {
              window.addEventListener('updated', fn)
              return { dispose: () => window.removeEventListener('updated', fn) }
            },
          },
        },
      })
      if (dark)
        document.addEventListener('DOMContentLoaded', () =>
          document.documentElement.classList.add('dark'),
        )
    },
    { dark, documentText },
  )
  await page.goto(tools.receiveDraft ? pathToFileURL(resolve('dist/panel.html')).href : url)
  await expect(page.locator('.card')).toHaveCount(4)
  return request
}
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const box = (p: Page, id: string) => p.locator('.react-flow__node[data-id="' + id + '"]')
async function center(el: Locator) {
  const rect = await el.boundingBox()
  if (!rect) throw Error('元素不可见')
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}
async function drag(page: Page, from: Locator, to: Locator | { x: number; y: number }) {
  const a = await center(from),
    b = 'x' in to ? to : await center(to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 18 })
  await page.mouse.up()
}
test.afterEach(() => expect(errors).toEqual([]))

test('a blocked run opens the original Chat details from the pending list', async ({ page }) => {
  const pending = Promise.withResolvers<Poll>()
  await open(page, [
    Promise.resolve({ done: false, blocked: '等待 Orca 会话授权' }),
    pending.promise,
    pass,
  ])
  await button(page, '新建任务').click()
  await page.getByLabel('任务需求').fill('等待授权的任务')
  await button(page, '开始执行').click()
  await expect(button(page, '复制会话 ID')).toBeVisible()
  const address = await page.locator('.session pre').first().innerText()
  expect(address).toMatch(/^orca_session_id:/)
  await page.getByTitle('返回任务').click()
  await button(page, '待处理 1').click()
  await expect(page.locator('.attention-heading')).toContainText('等待会话授权')
  await page.locator('.record').click()
  await expect(page.locator('.session pre').first()).toHaveText(address)
  await button(page, '复制会话 ID').click()
  await expect(page.locator('.session [role="status"]')).toContainText(/复制/)
  pending.resolve({ done: true, output: '完成' })
  await expect(page.locator('.delivery')).toContainText('流程已完成')
})

test('choose and persist model, effort and Skills, inspect historical tasks and change notification preferences', async ({
  page,
}) => {
  await open(page, ['实现完成', pass, '第二次完成', pass])
  await button(page, '编辑 快速开发').click()
  await box(page, 'agent').click()
  await page.getByRole('combobox', { name: '模型', exact: true }).selectOption('demo-codex')
  await page.getByLabel('思考强度').selectOption('high')
  await button(page, '添加 Skill').click()
  await page.getByPlaceholder('搜索或填写项目 Skill 名称').fill('tdd')
  await page.locator('.skill-list button').filter({ hasText: 'tdd' }).click()
  await button(page, '完成').click()
  await expect(page.getByTitle('移除 tdd')).toBeVisible()
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v2')
  await page.getByTitle('返回模板').click()
  for (const title of ['第一个需求', '第二个需求']) {
    await button(page, '新建任务').click()
    await page.locator('.preflight summary').click()
    await expect(page.locator('.preflight')).toContainText('demo-codex · high · $tdd')
    await page.getByLabel('任务需求').fill(title)
    await button(page, '开始执行').click()
    await expect(page.locator('.top .badge')).toHaveText('已完成')
    await page.getByTitle('返回任务').click()
  }
  await button(page, '已完成 2').click()
  await expect(page.locator('.record')).toHaveCount(2)
  await button(page, '通知偏好').click()
  await button(page, '仅需介入时').click()
  await expect(page.getByLabel('任务已完成')).not.toBeChecked()
  await button(page, '保存偏好').click()
  await button(page, '通知偏好').click()
  await expect(page.getByLabel('任务已完成')).not.toBeChecked()
  await page.keyboard.press('Escape')
  await page.getByTitle('关闭桌面通知').click()
  await expect(page.getByTitle('开启桌面通知')).toBeVisible()
  await page.getByPlaceholder('搜索任务、流程或工作区').fill('第一个')
  await expect(page.locator('.record')).toHaveCount(1)
  await page.locator('.record').click()
  await box(page, 'agent').click()
  await button(page, '配置').click()
  await expect(page.locator('.inspector')).toContainText('demo-codex · high')
  await expect(page.locator('.inspector')).toContainText('tdd')
  await button(page, '输入').click()
  await expect(page.locator('.inspector pre')).toContainText('$tdd')
  await box(page, 'review').click()
  await button(page, '从此节点继续').click()
  await expect(page.getByLabel('已有 Worktree', { exact: true })).toBeDisabled()
  await expect(page.getByLabel('任务需求')).toHaveValue('第一个需求')
  await button(page, '取消').click()
  await page.getByTitle('返回任务').click()
  await page.getByTitle('删除任务记录').last().click()
  await button(page, '确认删除').click()
  await expect(page.locator('.record')).toHaveCount(1)
  await expect(page.locator('.record')).toContainText('第二个需求')
})

test('configure a test and decision, require consent, inspect a failed exit and Diff then approve', async ({
  page,
}) => {
  const request = await open(page, [], true, {
    command: async () => ({
      code: 1,
      aborted: false,
      timedOut: false,
      truncated: false,
      output: 'one failure',
    }),
    track: async () => async () => ({
      files: [
        {
          path: 'src/math.ts',
          status: 'M',
          before: ' M',
          after: ' M',
          diff: '--- a/src/math.ts\n+++ b/src/math.ts\n@@ -1 +1 @@\n-const a = 1\n+const a = 2\n',
        },
      ],
    }),
  })
  const flow = blankFlow()
  flow.name = '测试分流'
  flow.nodes.push(
    newNode('test', 0, 144, 'test'),
    newNode('condition', 0, 288, 'decision'),
    newNode('approval', 320, 432, 'manual'),
  )
  flow.nodes[1].y = 576
  flow.edges = [
    { source: 'start', port: 'next', target: 'test' },
    { source: 'test', port: 'next', target: 'decision' },
    { source: 'decision', port: 'yes', target: 'end' },
    { source: 'decision', port: 'no', target: 'manual' },
    { source: 'manual', port: 'approve', target: 'end' },
  ]
  await request('save', flow)
  await button(page, '编辑 测试分流').click()
  await box(page, 'test').click()
  await page.getByLabel('测试命令').fill('npm test')
  await page.getByLabel('非零退出时').selectOption('branch')
  await box(page, 'decision').click()
  await page.getByLabel('判断字段').selectOption('exitCode')
  await page.getByLabel('比较方式').selectOption('eq')
  await page.getByLabel('比较值').fill('0')
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v2')
  await page.screenshot({ path: '.orca/conditions.png' })
  await page.getByTitle('返回模板').click()
  await page
    .locator('article')
    .filter({ hasText: '测试分流' })
    .getByText('执行', { exact: true })
    .click()
  await page.getByLabel('任务需求').fill('检查测试结果')
  await expect(button(page, '开始执行')).toBeDisabled()
  await expect(page.locator('.confirm-commands')).toContainText('npm test')
  await page.getByRole('checkbox').check()
  await page.getByLabel('已有 Worktree', { exact: true }).selectOption('other')
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('checkbox').check()
  await button(page, '开始执行').click()
  await expect(button(page, '同意继续')).toBeVisible()
  await expect(page.getByRole('log')).toContainText('选择「否则」')
  await expect(page.locator('.delivery')).toContainText('退出码 1')
  await box(page, 'test').click()
  await expect(page.locator('.inspector .badge')).toHaveText('未通过')
  await expect(page.locator('.inspector')).toContainText('退出码 1')
  await expect(page.locator('.inspector pre')).toContainText('one failure')
  await button(page, '变更').click()
  await page.getByText('src/math.ts', { exact: true }).click()
  await expect(page.locator('.patch')).toContainText('+const a = 2')
  await page.screenshot({ path: '.orca/diff.png' })
  await page.keyboard.press('Escape')
  await page.getByTitle('返回任务').click()
  await button(page, '待处理 1').click()
  await expect(page.locator('.record')).toContainText('人工确认 · 第 1 轮')
  await page.setViewportSize({ width: 350, height: 740 })
  await page.screenshot({ path: '.orca/task-list.png' })
  await page.locator('.record').click()
  await button(page, '同意继续').click()
  await expect(page.locator('.top .badge')).toHaveText('已完成')
  await page.getByTitle('关闭详情').click()
  await box(page, 'decision').click()
  await button(page, '从此节点继续').click()
  await page.getByRole('checkbox').check()
  await button(page, '开始执行').click()
  await expect(button(page, '同意继续')).toBeVisible()
  await expect(page.getByRole('log')).toContainText('保留前 2 次节点结果')
})
test('copy, edit prompts, edge insertion, undo, layout, save and reopen', async ({ page }) => {
  await open(page)
  await page.getByTitle('复制流程').first().click()
  await expect(page.locator('.title')).toHaveValue('快速开发 副本')
  await box(page, 'agent').click()
  await page.getByLabel('首次执行提示词').fill('新提示词 {{input.requirement}}')
  await page.locator('.title').fill('联调编辑')
  await page.getByTitle('插入节点').first().click()
  await page.locator('dialog').getByText('人工确认').click()
  await expect(page.locator('.flowbox')).toHaveCount(5)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.flowbox')).toHaveCount(4)
  await page.keyboard.press('Control+y')
  await expect(page.locator('.flowbox')).toHaveCount(5)
  await page.getByTitle('自动布局').click()
  await page.keyboard.press('Control+s')
  await expect(page.locator('.version')).toHaveText('v2')
  await page.getByTitle('返回模板').click()
  await button(page, '编辑 联调编辑').click()
  await box(page, 'agent').click()
  await expect(page.getByLabel('首次执行提示词')).toHaveValue('新提示词 {{input.requirement}}')
  await page.screenshot({ path: '.orca/editor.png' })
})
test('create blank, drag, wire, move, save and remove', async ({ page }) => {
  await open(page)
  await button(page, '新建流程').click()
  await page.locator('.title').fill('测试流程')
  const pos = await center(page.locator('.canvas'))
  await drag(page, page.locator('.toolbox').getByText('Codex 开发'), pos)
  const agent = page.locator('.react-flow__node').filter({ hasText: 'Codex 开发' })
  await expect(agent).toHaveCount(1)
  await drag(page, box(page, 'start').locator('.port.next'), agent.locator('[data-handleid="in"]'))
  await drag(page, agent.locator('.port.next'), box(page, 'end').locator('[data-handleid="in"]'))
  await expect(page.locator('.react-flow__edge')).toHaveCount(2)
  const initial = await center(agent)
  await drag(page, agent, { x: initial.x + 90, y: initial.y })
  expect((await center(agent)).x).toBeGreaterThan(initial.x + 55)
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v1')
  await page.getByTitle('返回模板').click()
  await page.locator('article').filter({ hasText: '测试流程' }).getByTitle('删除流程').click()
  await button(page, '确认删除').click()
  await expect(page.locator('.card')).toHaveCount(4)
})
test('run, rework, inspect rounds, confirm and see final state', async ({ page }) => {
  await open(page, ['初版', fail, '修复后', pass], true)
  await page
    .locator('article')
    .filter({ hasText: '开发与人工验收' })
    .getByText('执行', { exact: true })
    .click()
  await expect(page.locator('summary').filter({ hasText: '启动前有' })).toContainText('1 项变更')
  await page.getByLabel('任务需求').fill('修复算式')
  await page.screenshot({ path: '.orca/launch.png' })
  await button(page, '开始执行').click()
  await expect(button(page, '同意继续')).toBeVisible()
  await expect(page.locator('.edge-label')).toContainText(['返工 1/3'])
  await expect(page.locator('.react-flow__edge')).toHaveCount(6)
  await page.screenshot({ path: '.orca/monitor.png' })
  await box(page, 'review').click()
  await page.getByLabel('节点轮次').selectOption('1')
  await expect(page.locator('.review-result')).toContainText('P1 · example.ts:1')
  await expect(page.locator('.review-result')).toContainText('更改结果')
  await box(page, 'agent').click()
  await page.getByLabel('节点轮次').selectOption('1')
  await expect(page.locator('.inspector pre')).toHaveText('初版')
  await button(page, '输入').click()
  await expect(page.locator('.inspector pre')).toContainText('修复算式')
  await box(page, 'approval').click()
  await page.getByLabel('补充意见').fill('验收通过')
  await button(page, '同意继续').click()
  await expect(page.locator('.top .badge')).toHaveText('已完成')
  await expect(page.getByRole('log')).toContainText('任务已完成')
  await page.evaluate(() => {
    Object.assign(window.orca, {
      files: {
        saveAs: async ({ data, suggestedName }: { data: string; suggestedName: string }) => {
          document.body.dataset.report = data
          document.body.dataset.name = suggestedName
          return { status: 'saved' }
        },
      },
    })
  })
  await page.getByTitle('导出交付报告').click()
  const text = await page.getByLabel('Markdown 预览').inputValue()
  expect(text).not.toMatch(/修复算式|初版|验收通过/)
  await button(page, '保存 .md').click()
  await expect(page.locator('body')).toHaveAttribute('data-report', text)
  await expect(page.locator('body')).toHaveAttribute('data-name', 'OrcaFlow-report.md')
})
test('node inspector stacks full-width fields below its header in the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 533, height: 932 })
  await open(page)
  await button(page, '编辑 快速开发').click()
  await box(page, 'start').click()
  const panel = page.locator('.inspector')
  const name = panel.getByLabel('节点名称')
  await expect(name).toBeVisible()
  const header = (await panel.locator('header').boundingBox())!
  const field = (await name.boundingBox())!
  expect(field.width).toBeGreaterThan((await panel.boundingBox())!.width * 0.8)
  expect(field.y).toBeGreaterThanOrEqual(header.y + header.height)
})
test('narrow editor and monitor: pause, resume and stop while a request is active', async ({ page }) => {
  await page.setViewportSize({ width: 354, height: 735 })
  const pending = Promise.withResolvers<Poll>()
  await open(page, [pending.promise])
  await button(page, '编辑 快速开发').click()
  await box(page, 'review').click()
  await expect(page.getByLabel('最大自动返工次数')).toBeVisible()
  await page.getByTitle('关闭属性').click()
  const loop = await page.locator('.edge-label').getByText('返工').boundingBox()
  expect(loop?.x).toBeGreaterThan(0)
  await page.screenshot({ path: '.orca/narrow.png' })
  await expect(page.locator('.editbar').getByText('执行', { exact: true })).toHaveCount(0)
  await page.getByTitle('返回模板').click()
  await page
    .locator('article')
    .filter({ hasText: '快速开发' })
    .getByText('执行', { exact: true })
    .click()
  await page.getByLabel('任务需求').fill('只读演练')
  await button(page, '开始执行').click()
  await expect(page.getByRole('log')).toContainText('已发送请求')
  await button(page, '暂停').click()
  await expect(page.locator('.top .badge')).toHaveText('正在暂停')
  await button(page, '取消暂停').click()
  await button(page, '停止').click()
  await button(page, '确认停止').click()
  await expect(page.locator('.top .badge')).toHaveText('停止中')
  pending.resolve({ done: true, output: '完成' })
  await expect(page.locator('.top .badge')).toHaveText('已停止')
})

test('an external TAPD work item opens a populated sidebar draft without executing, then reaches parallel review and statistics', async ({
  page,
}) => {
  await page.setViewportSize({ width: 510, height: 940 })
  const folder = await mkdtemp(resolve(tmpdir(), 'flow-ui-'))
  try {
    const blockingPass = fail.replace('changes_requested', 'pass')
    const request = await open(
      page,
      ['已分析', '已修复', blockingPass, fail, '已返工', pass, pass],
      false,
      {
        receiveDraft: () => receiveDraft(folder),
      },
    )
    const item = {
      source: 'tapd',
      kind: 'bug',
      id: '123456',
      title: '示例缺陷：提示未更新',
      link: 'https://www.tapd.cn/1234/bugtrace/bugs/view/123456',
      description: '连续点击后提示未更新。',
      priority: '高',
      status: '新建',
      workspace: 'path:/another',
    }
    await sendDraft(
      item,
      async (args) => {
        if (args[1] === 'list')
          return { plugins: [{ pluginKey: 'local.flow-studio', version: '0.3.0', status: 'running' }] }
        expect(args).toEqual(['plugin', 'open', 'local.flow-studio', '--panel', 'flow'])
        return {}
      },
      folder,
    )
    await expect(page.getByRole('dialog', { name: '新建任务' })).toBeVisible()
    await expect(page.getByLabel('已有 Worktree', { exact: true })).toHaveValue('other')
    await expect(page.getByLabel('执行流程', { exact: true })).toHaveValue('tapd')
    await expect(page.getByLabel('任务需求')).toHaveValue(parseDraft(item).requirement)
    await expect(page.getByLabel('触发方式')).toHaveValue('immediate')
    expect((await request('library')).runs).toHaveLength(0)
    await page.screenshot({ path: '.orca/phase3-dispatch.png' })
    await button(page, '开始执行').click()
    await expect(button(page, '同意继续')).toBeVisible()
    await expect(page.getByRole('log')).toContainText('确认方案')
    await button(page, '同意继续').click()
    await expect(page.getByRole('log')).toContainText('汇总 2 份审查结果')
    await expect(page.getByRole('log')).toContainText('自动返工 1/3 · 1 个问题')
    await expect(page.getByRole('log')).toContainText('人工验收')
    await expect(page.locator('.delivery')).toContainText('回归检查 · 通过')
    await button(page, '同意继续').click()
    await expect(page.locator('.top .badge')).toHaveText('已完成')
    await page.getByTitle('关闭详情').click()
    await box(page, 'review').click()
    await expect(page.locator('.reviewers')).toContainText('回归检查')
    await expect(page.locator('.inspector')).toContainText('汇总结果')
    await page.getByLabel('节点轮次').selectOption('1')
    await expect(page.locator('.reviewer > summary')).toHaveText(['主审 · 需返工', '回归检查 · 需返工'])
    await expect(page.locator('.inspector .review-result').first()).toContainText('主审、回归检查')
    await page.screenshot({ path: '.orca/phase3-review.png' })
    await button(page, '会话').click()
    await expect(page.locator('.reviewers pre').filter({ hasText: 'orca_session_id:' })).toHaveCount(2)
    await page.getByTitle('返回任务').click()
    await button(page, '统计').click()
    await page.getByLabel('统计流程').selectOption('tapd')
    await expect(page.locator('.statistics')).toContainText('节点耗时')
    await expect(page.locator('.statistics')).toContainText('已结束 1 次')
    await expect(page.locator('.statistics')).toContainText('自动返工 1 次')
    await page.screenshot({ path: '.orca/phase3-statistics.png' })
  } finally {
    await page.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('new deliveries never replace a typed draft, and an unavailable hint cannot select an unrelated tree', async ({
  page,
}) => {
  const drafts: ReturnType<typeof parseDraft>[] = []
  const request = await open(page, [], false, { receiveDraft: async () => drafts.shift() ?? null })
  await button(page, '新建任务').click()
  await page.getByLabel('任务需求').fill('正在填写的任务')
  drafts.push(
    parseDraft({
      source: 'external',
      title: '另一个任务',
      requirement: '只读检查',
      workspace: 'path:/gone',
      flowId: 'retired',
    }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => drafts.length).toBe(0)
  await expect(page.getByLabel('任务需求')).toHaveValue('正在填写的任务')
  await button(page, '取消').click()
  await expect(page.getByLabel('任务需求')).toHaveValue(/另一个任务/)
  await expect(page.getByLabel('已有 Worktree', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('执行流程', { exact: true })).toHaveValue('')
  await expect(button(page, '开始执行')).toBeDisabled()
  await button(page, '取消').click()
  expect((await request('library')).runs).toHaveLength(0)
})

test('deliveries wait for modal confirmation and unsaved template changes without replacing either', async ({
  page,
}) => {
  const drafts: ReturnType<typeof parseDraft>[] = []
  const request = await open(page, [], false, { receiveDraft: async () => drafts.shift() ?? null })
  async function dispatch(title: string) {
    drafts.push(parseDraft({ source: 'external', title, requirement: '只读检查' }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => drafts.length).toBe(0)
  }
  await page.getByTitle('删除流程').first().click()
  await dispatch('确认框后发派')
  await expect(page.getByRole('dialog', { name: '删除流程' })).toBeVisible()
  await expect(page.getByRole('dialog', { name: '新建任务' })).toHaveCount(0)
  await button(page, '取消').click()
  await expect(page.getByLabel('任务需求')).toHaveValue(/确认框后发派/)
  await button(page, '取消').click()
  await button(page, '编辑 快速开发').click()
  await page.getByLabel('流程名称').fill('尚未保存的更新')
  await dispatch('编辑后发派')
  await expect(page.getByRole('status')).toContainText('编辑后发派')
  await expect(page.getByLabel('流程名称')).toHaveValue('尚未保存的更新')
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v2')
  await page.getByTitle('返回模板').click()
  await expect(page.getByLabel('任务需求')).toHaveValue(/编辑后发派/)
  const library = await request('library')
  expect(library.flows[0].name).toBe('尚未保存的更新')
  expect(library.runs).toHaveLength(0)
})

test('configure independent reviewers, persist their own model and focus, insert a subflow and launch its snapshot', async ({
  page,
}) => {
  const request = await open(page, [pass, pass, '完成', pass])
  await button(page, '编辑 独立代码审查').click()
  await box(page, 'review').click()
  await button(page, '添加审查者').click()
  await page.getByLabel('审查者名称').fill('稳定性')
  await page.getByLabel('审查重点').fill('检查资源回收')
  await page
    .locator('.reviewer')
    .getByRole('combobox', { name: '模型', exact: true })
    .selectOption('demo-codex')
  await page.locator('.reviewer').getByLabel('思考强度').selectOption('high')
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v2')
  await page.getByTitle('返回模板').click()
  await button(page, '编辑 快速开发').click()
  await page.getByTitle('插入节点').first().click()
  await page.getByRole('dialog').getByText('子流程', { exact: true }).click()
  await page.getByLabel('引用流程').selectOption('audit')
  await page.getByTitle('保存 Ctrl+S').click()
  await expect(page.locator('.version')).toHaveText('v2')
  await page.screenshot({ path: '.orca/phase3-subflow.png' })
  await page.getByTitle('返回模板').click()
  await button(page, '新建任务').click()
  await expect(page.locator('dialog')).toContainText('已展开 1 个子流程')
  await expect(page.locator('dialog')).toContainText('并行审查节点')
  await page.getByLabel('任务需求').fill('验证子流程')
  await button(page, '开始执行').click()
  await expect(page.locator('.top .badge')).toHaveText('已完成')
  const run = await request('run', { id: (await request('library')).runs[0].id })
  expect(run.flow.nodes.filter((n) => n.kind === 'subflow')).toHaveLength(2)
  expect(run.steps.find((s) => s.reviewers)?.reviewers?.[1].turns[0].input).toContain('检查资源回收')
  expect(run.flow.nodes.find((n) => n.kind === 'review' && n.reviewers?.length)).toMatchObject({
    reviewers: [{ name: '稳定性', model: 'demo-codex', effort: 'high' }],
  })
})

test('configure and revoke a simulated trigger without starting a task', async ({ page }) => {
  await page.setViewportSize({ width: 357, height: 780 })
  const request = await open(page, [], true)
  await button(page, '新建任务').click()
  await page.getByLabel('任务需求').fill('触发器演练')
  await page.getByLabel('触发方式').selectOption('daily')
  await page.getByLabel('每天执行时间').fill('18:30')
  const create = button(page, '创建触发器')
  await expect(create).toBeDisabled()
  await page.getByLabel(/我允许按以上条件/).check()
  await expect(create).toBeEnabled()
  await page.getByLabel('每天执行时间').fill('19:30')
  await expect(create).toBeDisabled()
  await page.getByLabel(/我允许按以上条件/).check()
  await create.click()
  await expect(page.locator('.trigger-card')).toContainText('19:30')
  await expect(page.locator('.trigger-card')).toContainText('触发器演练')
  await page.screenshot({ path: '.orca/phase3-triggers.png' })
  await button(page, '暂停').click()
  await button(page, '启用').click()
  await expect(button(page, '暂停')).toBeVisible()
  await page.getByTitle('删除触发器').click()
  await button(page, '确认删除').click()
  await expect(page.locator('.trigger-card')).toHaveCount(0)
  expect(await request('triggers')).toEqual([])
  expect((await request('library')).runs).toHaveLength(0)
})

test('guided example goes through rework, diff, rejection and replay without live requests', async ({
  page,
}) => {
  const call = await open(page, [], true)
  const before = await call('library')
  await page.evaluate(() => {
    Object.assign(window.orca.plugin, {
      request: () => {
        throw Error('unexpected host request')
      },
    })
  })
  await button(page, '体验示例').click()
  await page.keyboard.press('Control+Shift+Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(page, '提交初版').click()
  await button(page, '查看审查结果').click()
  await page.getByRole('button', { name: /执行日志/ }).click()
  await expect(page.getByRole('log')).toContainText('自动返工 1/3')
  await expect(page.getByRole('log')).toContainText('复用 Codex 会话')
  await page.getByRole('button', { name: /执行日志/ }).click()
  await button(page, '提交返工').click()
  await button(page, '完成复审').click()
  await expect(button(page, '同意继续')).toBeVisible()
  await expect(page.locator('.review-result')).toContainText('1/4 返回 25%')
  await expect(page.locator('.delivery')).toContainText('自动返工 1 次')
  await expect(page.locator('.delivery')).toContainText('本次没有测试节点的执行记录')
  await page.screenshot({ path: '.orca/demo.png' })
  await page.getByTitle('导出交付报告').click()
  await expect(page.getByLabel('Markdown 预览')).not.toHaveValue(/NaN|补测|progress|1\/4/)
  await page.getByLabel('开发回复').check()
  await expect(page.getByLabel('Markdown 预览')).toHaveValue(/补测/)
  await button(page, '复制 Markdown').click()
  await expect(page.getByRole('dialog').getByRole('status')).toContainText(/已复制|已选中/)
  await page.keyboard.press('Escape')
  await page.locator('.delivery-review button').last().click()
  await expect(page.getByLabel('节点轮次')).toHaveValue('1')
  await expect(page.locator('.review-result')).toContainText('总数为零')
  await button(page, '交付报告').click()
  await page.locator('.file-change button').click()
  await expect(page.getByRole('dialog')).toContainText('+  return total === 0')
  await page.keyboard.press('Escape')
  await page.getByLabel('补充意见').fill('请复查')
  await button(page, '退回修改').click()
  await button(page, '提交返工').click()
  await button(page, '完成复审').click()
  await button(page, '同意继续').click()
  await expect(page.locator('.top .badge')).toHaveText('已完成')
  await expect(button(page, '从此节点继续')).toHaveCount(0)
  await expect(page.locator('.delivery')).toContainText('人工退回 1 次')
  await button(page, '再体验一次').click()
  await expect(button(page, '提交初版')).toBeVisible()
  await button(page, '退出示例').click()
  await expect(page.locator('.card')).toHaveCount(4)

  expect(await call('library')).toEqual(before)
  expect(await call('triggers')).toEqual([])
})

test('save dialog exports a standalone file and import creates a new copy after confirmation', async ({
  page,
}) => {
  const call = await open(page)
  await page.screenshot({ path: '.orca/home.png' })
  const before = await call('library')
  let saved: { suggestedName: string; data: string } | undefined
  await page.exposeFunction('captureSave', (input: typeof saved) => {
    const status = saved ? 'saved' : 'cancelled'
    saved = input
    return { status }
  })
  await page.evaluate(() => {
    Object.assign(window.orca, { files: { saveAs: Reflect.get(window, 'captureSave') } })
  })
  await page.getByTitle('导出流程').first().click()
  await button(page, '保存文件').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await button(page, '保存文件').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(saved?.suggestedName).toMatch(/\.orcaflow$/)
  expect(JSON.parse(saved!.data).flows).toEqual([before.flows[0]])
  await button(page, '导入流程').click()
  await page.getByLabel('模板 JSON').fill('invalid')
  await expect(page.getByRole('alert')).toContainText('JSON')
  await expect(button(page, '确认导入')).toBeDisabled()
  await page.getByLabel('模板 JSON').fill(saved!.data)
  await expect(page.locator('.file-preview')).toContainText('快速开发')
  await button(page, '取消').click()
  expect(await call('library')).toEqual(before)
  await button(page, '导入流程').click()
  await page.locator('input[type="file"]').setInputFiles({
    name: saved!.suggestedName,
    mimeType: 'application/json',
    buffer: Buffer.from(saved!.data),
  })
  await button(page, '确认导入').click()
  await expect(page.locator('.title')).toHaveValue('快速开发（导入）')
  await page.getByTitle('返回模板').click()
  await expect(page.locator('.card')).toHaveCount(5)
  expect((await call('library')).runs).toEqual([])
})

test('opening a file previews subflows, reviewer skills and commands before explicit import', async ({
  page,
}) => {
  const file = JSON.parse(await readFile('examples/test-driven-development.orcaflow', 'utf8'))
  file.flows[0].nodes[2].reviewers = [{ name: '第二位', prompt: '核对覆盖', skills: ['tdd'] }]
  const call = await open(page, [], false, {}, JSON.stringify(file))
  const preview = page.locator('.file-preview')
  await expect(preview).toContainText('子流程 · 1')
  await expect(preview).toContainText('npm test')
  await expect(preview).toContainText('$tdd')
  expect((await call('library')).flows).toHaveLength(4)
  await page.screenshot({ path: '.orca/preview.png' })
  await button(page, '确认导入').click()
  await expect(page.locator('.title')).toHaveValue('测试驱动开发 · npm')
  await page.getByTitle('返回模板').click()
  await expect(page.locator('.card')).toHaveCount(6)
  await page
    .locator('.card')
    .filter({ hasText: '测试驱动开发 · npm' })
    .getByText('执行', { exact: true })
    .click()
  await page.getByLabel('任务需求').fill('检查测试')
  await expect(button(page, '开始执行')).toBeDisabled()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  expect((await call('library')).runs).toEqual([])
})

test('narrow sidebar keeps demo and import usable and defers external deliveries', async ({ page }) => {
  await page.setViewportSize({ width: 330, height: 740 })
  const queue: ReturnType<typeof parseDraft>[] = []
  await open(page, [], false, { receiveDraft: async () => queue.shift() ?? null })
  await button(page, '导入流程').click()
  await page.getByLabel('模板 JSON').fill(await readFile('examples/bug-fix.orcaflow', 'utf8'))
  await expect(button(page, '确认导入')).toBeInViewport()
  await button(page, '取消').click()
  await button(page, '体验示例').click()
  queue.push(parseDraft({ source: 'external', title: '新需求', requirement: '等待处理' }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await button(page, '提交初版').click()
  await button(page, '查看审查结果').click()
  await button(page, '提交返工').click()
  await button(page, '完成复审').click()
  await expect(button(page, '同意继续')).toBeInViewport()
  await page.screenshot({ path: '.orca/demo-narrow.png' })
  await button(page, '退出示例').click()
  await expect(page.getByLabel('任务需求')).toHaveValue('新需求\n\n等待处理')
})
