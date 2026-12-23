import { strict as assert } from 'node:assert'
import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { parseDraft, matchWorkspace } from '../../src/dispatch'
import { sendDraft, receiveDraft } from '../../src/worker/dispatch'
import { host } from '../host'
import type { Chat, Command } from '../../src/worker/cli'

const bug = {
  source: 'tapd',
  kind: 'bug',
  id: '123456',
  title: '弹窗 & 反馈',
  link: 'https://www.tapd.cn/1234/bugtrace/bugs/view/123456',
  priority: '高',
  status: '处理中',
  description: '换行\n输入原样保留 {{input.path}}',
  workspace: 'path:/demo',
}
const plugin = { pluginKey: 'local.flow-studio', status: 'running', version: '0.3.0' }
const cli: Command = async (args) => (args[1] === 'list' ? { plugins: [plugin] } : {})
async function sandbox(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'Orca Flow inbox '))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}
test('TAPD drafts support bugs, stories, and generic external tasks, never authorization fields', () => {
  const draft = parseDraft(bug)
  assert.match(draft.requirement, /TAPD 缺陷 #123456 · 弹窗 & 反馈/)
  assert.ok(draft.requirement.includes(bug.link))
  assert.match(draft.requirement, /优先级：高/)
  assert.ok(draft.requirement.includes(bug.description))
  const story = parseDraft({
    ...bug,
    kind: 'story',
    link: bug.link.replace('bugtrace/bugs', 'prong/stories'),
  })
  assert.match(story.requirement, /TAPD 需求/)
  const other = parseDraft({
    source: 'external',
    title: '测试任务',
    requirement: '示例',
    flowId: 'audit',
  })
  assert.deepEqual(other, {
    source: 'external',
    title: '测试任务',
    requirement: '测试任务\n\n示例',
    flowId: 'audit',
  })
  for (const extra of [
    { id: '333' },
    { kind: 'story' },
    { link: 'file:///demo' },
    { link: bug.link.replace('www.tapd.cn', 'www.tapd.cn.example.org') },
    { link: bug.link + '?token=secret' },
    { link: bug.link.replace('www.', 'name@www.') },
    { description: 'x'.repeat(10001) },
    { description: '\0' },
    { command: 'x' },
    { commandsConfirmed: true },
    { authorized: true },
    { start: true },
    { spec: {} },
    { token: 'private' },
  ])
    assert.throws(() => parseDraft({ ...bug, ...extra }))
})
test('worktree hints require an exact unambiguous match, including Windows paths', () => {
  const w = { path: 'E:/Demo/App', id: 'tree-1', project: 'demo', name: 'main', branch: 'main' }
  assert.equal(matchWorkspace('path:e:\\demo\\App\\', [w]), 'tree-1')
  assert.equal(matchWorkspace('id:tree-1', [w]), 'tree-1')
  assert.equal(matchWorkspace('path:E:/demo/App', [w, { ...w, id: 'tree-2' }]), '')
  assert.equal(matchWorkspace('main', [w]), '')
  assert.equal(matchWorkspace('path:/demo/app', [{ ...w, path: '/demo/App' }]), '')
})
test('sender navigates via the public plugin CLI, one private draft enters only the sidebar, no agent launched', async (t) => {
  const folder = await sandbox(t)
  const commands: string[][] = []
  const result = await sendDraft(
    bug,
    async (args) => {
      commands.push(args)
      assert.equal(await receiveDraft(folder), null)
      return cli(args)
    },
    folder,
  )
  assert.equal(result.queued, true)
  assert.deepEqual(commands, [
    ['plugin', 'list'],
    ['plugin', 'open', plugin.pluginKey, '--panel', 'flow'],
  ])
  let launches = 0
  const chat: Chat = {
    launch: async () => {
      launches++
      return 'none'
    },
    checkBinding: async () => {},
    send: async () => '',
    poll: async () => ({ done: false }),
  }
  const tools = { receiveDraft: () => receiveDraft(folder) }
  const editor = host(chat, undefined, undefined, { ...tools, surface: 'editor' })
  assert.equal(await editor('receiveDraft'), null)
  const panel = host(chat, undefined, undefined, tools)
  const drafts = await Promise.all([panel('receiveDraft'), panel('receiveDraft')])
  assert.deepEqual(drafts.filter(Boolean), [parseDraft(bug)])
  assert.equal(await panel('receiveDraft'), null)
  assert.deepEqual(await readdir(folder), [])
  assert.deepEqual((await panel('library')).runs, [])
  assert.equal(launches, 0)
})
test('failed navigation, ambiguous installs or incompatible versions never leave a runnable draft', async (t) => {
  const folder = await sandbox(t)
  for (const plugins of [
    [],
    [plugin, plugin],
    [{ ...plugin, version: '0.2.0' }],
    [{ ...plugin, pluginKey: 'other.flow-studio' }],
    [{ ...plugin, status: 'disabled' }],
  ]) {
    await assert.rejects(
      sendDraft(bug, async () => ({ plugins }), folder),
      /Orca Flow/,
    )
  }
  await assert.rejects(
    sendDraft(
      bug,
      async (args) => {
        if (args[1] === 'open') throw Error('Orca offline')
        return { plugins: [plugin] }
      },
      folder,
    ),
    /offline/,
  )
  assert.deepEqual(await readdir(folder), [])
})
test('expired or malformed deliveries cannot hide a later item or consume unrelated files', async (t) => {
  const folder = await sandbox(t)
  const first = await sendDraft(bug, cli, folder)
  await rename(
    join(folder, first.id + '.json'),
    join(folder, '1000000000000-' + crypto.randomUUID() + '.json'),
  )
  for (const suffix of ['.tmp', '.json.claim'])
    await writeFile(join(folder, '1000000000000-' + crypto.randomUUID() + suffix), 'abandoned')
  await writeFile(join(folder, 'notes.tmp'), 'unrelated')
  await writeFile(join(folder, 'notes.json'), 'unrelated')
  await writeFile(join(folder, Date.now() - 500 + '-' + crypto.randomUUID() + '.json'), '{"start":true}')
  await sendDraft(bug, cli, folder)
  await assert.rejects(receiveDraft(folder), /格式无效/)
  assert.deepEqual(await receiveDraft(folder), parseDraft(bug))
  assert.deepEqual((await readdir(folder)).sort(), ['notes.json', 'notes.tmp'])
})

test('an unrelated broken plugin entry does not block the compatible receiver', async (t) => {
  const folder = await sandbox(t)
  const expected = 'buleligthshadow.flow-studio'
  await sendDraft(
    bug,
    async (args) => {
      if (args[1] === 'list')
        return { plugins: [{ status: 'error' }, { ...plugin, status: 'idle', pluginKey: expected }] }
      assert.deepEqual(args, ['plugin', 'open', expected, '--panel', 'flow'])
      return {}
    },
    folder,
  )
  assert.deepEqual(await receiveDraft(folder), parseDraft(bug))
})
