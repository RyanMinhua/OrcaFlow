// Exercise both generated workers and the stdin client together. The only CLI
// available to this test is a Node fixture, in a disposable user profile.
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('TAPD companion and UTF-8 stdin client deliver to the packaged Flow sidebar via local CLI', async (t) => {
  const original = process.cwd()
  const folder = await mkdtemp(join(tmpdir(), 'Orca Flow bridge '))
  const env = {
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
    ORCA_CLI_COMMAND: process.env.ORCA_CLI_COMMAND,
  }
  t.after(async () => {
    process.chdir(original)
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(folder, { recursive: true, force: true })
  })
  process.chdir(folder)
  Object.assign(process.env, { USERPROFILE: folder, HOME: folder, ORCA_CLI_COMMAND: process.execPath })
  assert.equal(homedir(), folder)
  const manifest = (await import('../dist/orca-plugin.json', { with: { type: 'json' } })).default
  const target = 'local.' + manifest.id
  const panelId = manifest.contributes.panels[0].id
  const list = { plugins: [{ pluginKey: target, version: manifest.version, status: 'idle' }] }
  // Node interprets the first argument "plugin" as the program in this temp directory.
  const stub = [
    'const args=process.argv.slice(2)',
    "require('node:assert/strict').deepEqual(args.splice(-3),['--environment','local','--json'])",
    'const list=' + JSON.stringify(list),
    "if(args[0]==='list')require('node:assert/strict').deepEqual(args,['list'])",
    "else require('node:assert/strict').deepEqual(args," +
      JSON.stringify(['open', target, '--panel', panelId]) +
      ')',
    "console.log(JSON.stringify({ok:true,result:args[0]==='list'?list:{}}))",
  ]
  await writeFile(join(folder, 'plugin'), stub.join('\n'))
  const tapd = await import('../dist-tapd/src/worker.mjs')
  const flow = await import('../dist/worker.mjs')
  function activate(worker) {
    const requests = new Map()
    worker.default({
      panels: { handle: (name, fn) => requests.set(name, fn), post: () => {} },
      events: { on: () => ({ dispose() {} }) },
      storage: { get: async () => null, keys: async () => [] },
      host: { call: async () => ({ ok: true }) },
      log: () => {},
    })
    t.after(() => worker.deactivate())
    return (key, input, surface = 'panel') =>
      requests.get(key)(input, { panel: { surface, contributionId: panelId } })
  }
  tapd.setPollingEnabled(false)
  const send = activate(tapd)
  const get = activate(flow)
  const item = {
    source: 'tapd',
    kind: 'story',
    title: '资源清理',
    link: 'https://www.tapd.cn/42/prong/stories/view/123',
    id: '123',
    workspace: 'path:/demo',
    description: '保留 & <原文> 和换行\n不经 shell',
  }
  assert.equal((await send('tapd.flow', item)).queued, true)
  assert.equal(await get('receiveDraft', undefined, 'editor'), null)
  const delivered = await get('receiveDraft')
  assert.equal(delivered.workspace, item.workspace)
  assert.ok(delivered.requirement.includes(item.description))
  assert.ok(delivered.requirement.includes(item.link))
  assert.equal(await get('receiveDraft'), null)

  const run = (input) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        fileURLToPath(new URL('../scripts/dispatch.ts', import.meta.url)),
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 15000, input },
    )
  const message = { source: 'external', title: '终端发派', requirement: '检查中文输入', flowId: 'audit' }
  const ok = run('\uFEFF' + JSON.stringify(message) + '\r\n')
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(JSON.parse(ok.stdout).queued, true)
  const other = await get('receiveDraft')
  assert.equal(other.requirement, '终端发派\n\n检查中文输入')
  assert.equal(other.flowId, 'audit')
  for (const input of [
    '{bad',
    ' '.repeat(65537),
    JSON.stringify({ ...message, token: 'keep-private' }),
  ]) {
    const result = run(input)
    assert.equal(result.status, 1, result.stderr)
    assert.doesNotMatch(result.stderr, /keep-private/)
  }
  assert.deepEqual((await get('library')).runs, [])
  assert.deepEqual(await get('triggers'), [])
  assert.deepEqual(await readdir(join(folder, '.orca-flow', 'inbox')), [])
})
