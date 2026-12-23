import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { promisify } from 'node:util'

const windows = process.platform === 'win32'
const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
const execute = promisify(execFile)
const limit = 16_000
const omission = '\n…中间输出已省略…\n'

// The command is the exact, user-confirmed template text. Do not interpolate any task data here.
export async function runCommand(
  cwd: string,
  command: string,
  timeoutSeconds: number,
  signal: AbortSignal,
) {
  if (!command.trim() || command.length > 8000 || /[\0\r\n]/.test(command))
    throw Error('请输入不超过 8000 个字符的单行命令')
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds * 1000 > 2_147_483_647)
    throw Error('命令超时时间无效')
  // cmd.exe silently falls back to the Windows directory for UNC working paths.
  if (windows && !/^[a-z]:[\\/]/i.test(cwd)) throw Error('Windows 命令需要带盘符的本地 Worktree 路径')

  let output = ''
  let truncated = false
  let timedOut = false
  let aborted = signal.aborted
  let readError: Error | undefined
  const result = (code: number | null) => ({ code, output, timedOut, aborted, truncated })
  if (aborted) return result(null)

  function append(text: string) {
    output += text
    if (output.length > limit) {
      truncated = true
      output = output.slice(0, 4000) + omission + output.slice(4000 + omission.length - limit)
    }
  }
  function capture(stream: Readable) {
    // npm/Node emit UTF-8, but cmd and Windows PowerShell on Chinese Windows often use CP936.
    const tryGbk = windows && Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh-CN')
    let decoder = new TextDecoder('utf-8', { fatal: tryGbk })
    stream.once('error', (error) => {
      readError = error
    })
    stream.on('data', (chunk: Buffer) => {
      try {
        append(decoder.decode(chunk, { stream: true }))
      } catch {
        try {
          decoder = new TextDecoder('gbk')
        } catch {
          decoder = new TextDecoder()
        }
        append(decoder.decode(chunk, { stream: true }))
      }
    })
    stream.on('end', () => {
      try {
        append(decoder.decode())
      } catch {
        append('�')
      }
    })
  }

  const shell = windows ? join(system32, 'cmd.exe') : '/bin/sh'
  const args = windows ? ['/d', '/s', '/c', '"' + command + '"'] : ['-c', command]
  const child = spawn(shell, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: windows,
    detached: !windows, // Isolate the process group for cancellation on POSIX.
  })
  capture(child.stdout)
  capture(child.stderr)

  return new Promise<ReturnType<typeof result>>((resolve, reject) => {
    const timer = setTimeout(() => stop(true), timeoutSeconds * 1000)
    const abort = () => stop(false)
    signal.addEventListener('abort', abort, { once: true })
    let drain: NodeJS.Timeout | undefined
    function cleanup() {
      clearTimeout(timer)
      clearTimeout(drain)
      signal.removeEventListener('abort', abort)
    }
    async function stop(timeout: boolean) {
      if (aborted || timedOut || !child.pid) return
      timedOut = timeout
      aborted = !timeout
      // A detached descendant could keep a pipe open even after the shell has gone.
      drain = setTimeout(() => {
        append('\n子进程仍占用输出管道，请核实是否已停止。')
        child.stdout.destroy()
        child.stderr.destroy()
      }, 4000)
      try {
        if (windows) {
          if (child.exitCode !== null || child.signalCode !== null) return
          await execute(join(system32, 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], {
            windowsHide: true,
            timeout: 3000,
          })
        } else process.kill(-child.pid, 'SIGKILL')
      } catch {
        if (child.exitCode === null && child.signalCode === null) {
          append('\n无法确认所有子进程已停止，请检查任务。')
          child.kill('SIGKILL')
        }
      }
    }
    child.once('error', (error) => {
      cleanup()
      reject(Error('命令进程异常：' + error.message))
    })
    child.once('close', (code, reason) => {
      cleanup()
      if (readError && !aborted && !timedOut)
        return reject(Error('命令输出读取失败：' + readError.message))
      if (reason && !timedOut && !aborted) append('\n进程收到信号 ' + reason)
      resolve(result(timedOut || aborted ? null : code))
    })
  })
}
