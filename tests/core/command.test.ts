import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { runCommand } from '../../src/worker/command'

async function workspace(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'Orca Flow 命令 & '))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}
const signal = new AbortController().signal
const node = (code: string) => 'node -e "' + code + '"'

test('commands run in the selected directory, merge both streams and preserve the exit code', async (t) => {
  const cwd = await workspace(t)
  const command = node("console.log(process.cwd()); console.error('错误 & 反馈'); process.exitCode = 7")
  const result = await runCommand(cwd, command, 10, signal)
  assert.equal(result.code, 7)
  assert.ok(result.output.includes(cwd))
  assert.ok(result.output.includes('错误 & 反馈'))
  assert.equal(result.truncated, false)
  assert.equal(result.timedOut, false)
  assert.equal(result.aborted, false)
})

test('a local npm test script and shell chaining work without interactive input', async (t) => {
  const cwd = await workspace(t)
  const command = node("process.stdin.on('end',()=>console.log('EOF'));process.stdin.resume()")
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: command } }))
  const result = await runCommand(cwd, 'npm --silent test && echo passed', 15, signal)
  assert.equal(result.code, 0, result.output)
  assert.match(result.output, /EOF[\s\S]*passed/)
})

test(
  'Windows supports explicit PowerShell and rejects cmd working-directory fallback',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const cwd = await workspace(t)
    const command =
      'powershell.exe -NoProfile -NonInteractive -Command "Write-Output \'{{input.path}}\'; exit 9"'
    const result = await runCommand(cwd, command, 15, signal)
    assert.equal(result.code, 9, result.output)
    assert.equal(result.output.trim(), '{{input.path}}')
    await assert.rejects(runCommand('\\\\host\\share', 'echo test', 10, signal), /盘符/)
  },
)

test('a verbose process keeps its first and last messages within the output limit', async (t) => {
  const cwd = await workspace(t)
  const command = node("console.log('开头'+'测试'.repeat(500000)+'结尾')")
  const result = await runCommand(cwd, command, 10, signal)
  assert.equal(result.code, 0)
  assert.equal(result.truncated, true)
  assert.ok(result.output.length <= 16000)
  assert.match(result.output, /^开头[\s\S]*结尾\s*$/)
  assert.doesNotMatch(result.output, /�/)
})

test('abort before launch and timeout during execution have distinct outcomes', async (t) => {
  const cwd = await workspace(t)
  const cancelled = await runCommand(cwd, 'echo unexpected', 10, AbortSignal.abort())
  assert.deepEqual(cancelled, {
    code: null,
    aborted: true,
    timedOut: false,
    output: '',
    truncated: false,
  })
  const slow = await runCommand(cwd, node("setTimeout(()=>console.log('late'),3000)"), 0.5, signal)
  assert.equal(slow.timedOut, true)
  assert.equal(slow.aborted, false)
  assert.equal(slow.code, null)
  assert.doesNotMatch(slow.output, /late/)
})

test('cancellation terminates a descendant holding the output pipe', async (t) => {
  const cwd = await workspace(t)
  await writeFile(
    join(cwd, 'child.cjs'),
    "console.log('ready');require('fs').writeFileSync('ready','');setTimeout(()=>console.log('late'),3000)",
  )
  const command = node(
    "require('child_process').spawn(process.execPath,['child.cjs'],{stdio:'inherit'})",
  )
  const controller = new AbortController()
  const timer = setInterval(() => {
    if (existsSync(join(cwd, 'ready'))) controller.abort()
  }, 50)
  t.after(() => clearInterval(timer))
  const cancelled = await runCommand(cwd, command, 10, controller.signal)
  assert.equal(cancelled.aborted, true)
  assert.equal(cancelled.timedOut, false)
  assert.equal(cancelled.code, null)
  assert.match(cancelled.output, /ready/)
  assert.doesNotMatch(cancelled.output, /late/)
})

test('invalid commands and process launch errors cannot be treated as passing', async (t) => {
  const cwd = await workspace(t)
  for (const invalid of [' ', 'echo first\nexit 1', 'a\0b', 'a'.repeat(8001)])
    await assert.rejects(runCommand(cwd, invalid, 10, signal), /单行命令/)
  await assert.rejects(runCommand(cwd, 'echo test', 0, signal), /超时时间/)
  await assert.rejects(runCommand(join(cwd, 'missing'), 'echo test', 10, signal), /命令进程异常/)
})
