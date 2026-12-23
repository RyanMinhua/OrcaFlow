import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { parseDraft, type TaskDraft } from '../dispatch'
import { command, type Command } from './cli'

const inbox = join(homedir(), '.orca-flow', 'inbox')
const filename = /^(\d{13})-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.(json|tmp|json\.claim)$/
const lifetime = 15 * 60_000
const maxBytes = 65536

async function checkDirectory(directory: string, create = false) {
  // Do not follow a link or junction out of the user's private inbox.
  for (const path of directory === inbox ? [dirname(directory), directory] : [directory]) {
    if (create) await mkdir(path, { recursive: true, mode: 0o700 })
    if (!(await lstat(path)).isDirectory()) throw Error('发派目录不可用')
  }
}

// Orca only routes plugin.request to a plugin's own worker. The sender and
// receiver exchange one short-lived, user-local file, never a shell command
// containing the work item or a network listener.
export async function sendDraft(input: unknown, cli: Command = command, directory = inbox) {
  parseDraft(input)
  const text = JSON.stringify(input)
  if (Buffer.byteLength(text) > maxBytes) throw Error('发派内容过长')
  const list = z.object({ plugins: z.array(z.unknown()) }).parse(await cli(['plugin', 'list']))
  const plugin = z.object({ pluginKey: z.string(), status: z.string(), version: z.string() })
  const candidates = list.plugins
    .map((p) => plugin.safeParse(p).data)
    .filter(
      (p) =>
        p &&
        /^(local|buleligthshadow)\.flow-studio$/i.test(p.pluginKey) &&
        ['running', 'idle'].includes(p.status) &&
        /^(?:0\.(?:[3-9]|\d{2,})|[1-9]\d*\.\d+)\.\d+$/.test(p.version),
    )
  if (candidates.length !== 1)
    throw Error(
      candidates.length
        ? '请只启用一个 Orca Flow 实例'
        : '请先安装并启用支持发派的 Orca Flow 0.3.0 或更新版本',
    )
  await checkDirectory(directory, true)
  const id = Date.now() + '-' + randomUUID()
  const pending = join(directory, id + '.tmp')
  await writeFile(pending, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  try {
    await cli(['plugin', 'open', candidates[0]!.pluginKey, '--panel', 'flow'])
    // Publish only after Orca has accepted the navigation. An open failure
    // must not surface a surprise task later.
    await rename(pending, join(directory, id + '.json'))
  } catch (error) {
    await unlink(pending).catch(() => {})
    throw error
  }
  return { queued: true, id }
}

export async function receiveDraft(directory = inbox): Promise<TaskDraft | null> {
  let files
  try {
    await checkDirectory(directory)
    files = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const names = files
    .filter((f) => f.isFile() && filename.test(f.name))
    .map((f) => f.name)
    .sort()
  for (const name of names) {
    const file = join(directory, name)
    const claim = file + '.claim'
    const [, stamp, extension] = filename.exec(name)!
    const age = Date.now() - Number(stamp)
    if (age > lifetime || age < -60_000) {
      await unlink(file).catch(() => {})
      continue
    }
    if (extension !== 'json') continue
    // Two concurrent renames of an already open file can both succeed on
    // Windows. Exclusive creation grants exactly one consumer the delivery.
    try {
      await writeFile(claim, '', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      const info = await lstat(file)
      if (!info.isFile()) continue
      const text = info.size <= maxBytes ? await readFile(file, 'utf8') : ''
      await unlink(file)
      try {
        return parseDraft(JSON.parse(text))
      } catch {
        throw Error('外部任务格式无效，未启动任何任务')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    } finally {
      await unlink(claim).catch(() => {})
    }
  }
  return null
}
