import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from 'diff'
import type { ChangeSet, FileChange } from '../changes'
import type { Worktree } from '../protocol'
import { pathKey } from './cli'

const maxFile = 256 * 1024
const maxTotal = 4 * 1024 * 1024
const large = '文件超过 256 KiB，未生成 Diff'
const limited = '超出采集上限，未生成 Diff'
const unsafe = '链接或特殊文件，未读取内容'
type Content = { text?: string; hash?: string; stamp?: string; note?: string }
type Entry = {
  record: string
  xy: string
  head?: string
  exists: boolean
  hidden?: boolean
  body: Content
}
// Only the summary and bounded patches leave the worker. A snapshot is never serialized.
export type Snapshot = { root: string; head: string; entries: Map<string, Entry>; partial: boolean }

function git(root: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: root,
        windowsHide: true,
        encoding: 'buffer',
        timeout: 15000,
        maxBuffer: maxTotal + 65536,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      },
      (error, output) => (error ? reject(Error('Git 文件变更采集失败或超出上限')) : resolve(output)),
    )
    child.stdin?.on('error', reject).end(input)
  })
}

function content(data: Buffer): Content {
  const hash = createHash('sha256').update(data).digest('hex')
  if (data.includes(0) || !isUtf8(data)) return { hash, note: '二进制或非 UTF-8 文件' }
  return { hash, text: data.toString() }
}

async function readFile(path: string, budget: { left: number }): Promise<Content> {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile() || stat.nlink > 1 || pathKey(await realpath(path)) !== pathKey(path))
    return { note: unsafe }
  const stamp = stat.size + '/' + stat.mtimeNs
  if (stat.size > maxFile) return { stamp, note: large }
  if (stat.size > budget.left) return { stamp, note: limited }
  const size = Number(stat.size)
  budget.left -= size
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const check = await handle.stat({ bigint: true })
    if (!check.isFile() || check.dev !== stat.dev || check.ino !== stat.ino || check.nlink > 1)
      return { note: unsafe }
    const data = Buffer.alloc(size)
    const { bytesRead } = await handle.read(data, 0, size, 0)
    const end = await handle.stat({ bigint: true })
    if (bytesRead !== size || end.size !== stat.size || end.mtimeNs !== stat.mtimeNs)
      return { note: '采集期间文件发生变化' }
    return { stamp, ...content(data) }
  } finally {
    await handle.close()
  }
}

export async function capture(tree: Worktree): Promise<Snapshot> {
  const root = await realpath(tree.path)
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).toString().trimEnd()
  if (pathKey(top) !== pathKey(root)) throw Error('所选目录不是 Git Worktree 根目录')
  const raw = await git(root, [
    'status',
    '--porcelain=v2',
    '-z',
    '--branch',
    '--no-ahead-behind',
    '--no-renames',
    '--untracked-files=all',
    '--ignore-submodules=all',
  ])
  if (!isUtf8(raw)) throw Error('文件名含有非 UTF-8 字符，无法安全采集')
  const snapshot: Snapshot = { root, head: '', entries: new Map(), partial: false }
  const { entries } = snapshot
  for (const record of raw.toString().split('\0')) {
    if (record.startsWith('# branch.oid ')) snapshot.head = record.slice(13)
    if (!record || record.startsWith('#')) continue
    if (entries.size >= 10_000) throw Error('Git 变更超过一万项，已跳过采集')
    const fields = record.split(' ')
    const [type, xy, , mode, , workMode, oid] = fields
    const path = fields.slice(type === '1' ? 8 : type === '?' ? 1 : 10).join(' ')
    if (
      !path ||
      isAbsolute(path) ||
      path.split('/').some((s) => !s || /^(\.\.?|\.git)$/i.test(s)) ||
      (process.platform === 'win32' && /[\\:]/.test(path))
    ) {
      snapshot.partial = true
      continue
    }
    if (type === '?') {
      // A staged deletion followed by recreation also has a '?' record for this path.
      const old = entries.get(path)
      entries.set(path, {
        record: (old?.record ?? '') + record,
        xy: old ? 'D?' : '??',
        head: old?.head,
        exists: true,
        body: old?.body ?? {},
      })
    } else if (type === '1') {
      entries.set(path, {
        record,
        xy: xy.replaceAll('.', ' '),
        exists: workMode !== '000000',
        head: mode === '000000' ? undefined : oid,
        body: mode === '120000' || workMode === '120000' ? { note: unsafe } : {},
      })
    } else {
      entries.set(path, { record, xy, exists: true, body: { note: '未合并的路径，无法确定基线' } })
    }
  }
  if (!snapshot.head) throw Error('无法确认 Git HEAD')
  const budget = { left: maxTotal }
  const pending = entries.entries()
  // Git for Windows can list untracked paths *inside* a junction. Do not publish
  // their names, even when a file falls outside the content sampling budget.
  const directories = new Map<string, Promise<boolean>>()
  let count = 0
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const [path, entry] of pending) {
        if (entry.body.note) snapshot.partial = true
        if (!entry.exists || entry.body.note) continue
        const file = join(root, path)
        const parent = dirname(file)
        if (entry.xy === '??' && parent !== root) {
          if (!directories.has(parent) && directories.size < 256)
            directories.set(
              parent,
              realpath(parent).then(
                (p) => pathKey(p) === pathKey(parent),
                () => false,
              ),
            )
          if (!(await directories.get(parent))) {
            // An unverified path must not look like a deletion in the opposite snapshot.
            entry.hidden = true
            snapshot.partial = true
            continue
          }
        }
        if (++count > 256) entry.body = { note: limited }
        else entry.body = await readFile(file, budget).catch(() => ({ note: '文件内容不可用' }))
        if (!entry.body.hash) snapshot.partial = true
      }
    }),
  )
  return snapshot
}

// A clean endpoint has no snapshot entry. Reconstruct it from the other endpoint's
// HEAD object id. Check sizes first so git never expands a large binary into memory.
async function originals(root: string, ids: Set<string>) {
  const result = new Map<string, Content>()
  if (!ids.size) return result
  const info = await git(root, ['cat-file', '--batch-check'], [...ids].join('\n') + '\n')
  let left = maxTotal
  const read: string[] = []
  for (const line of info.toString().trim().split('\n')) {
    const [id, type, size] = line.split(' ')
    if (!ids.has(id) || type !== 'blob') continue
    if (+size > maxFile || +size > left) result.set(id, { note: +size > maxFile ? large : limited })
    else {
      left -= +size
      read.push(id)
    }
  }
  if (!read.length) return result
  const data = await git(root, ['cat-file', '--batch'], read.join('\n') + '\n')
  let offset = 0
  for (const id of read) {
    const start = data.indexOf('\n', offset) + 1
    const [key, type, size] = data.toString('ascii', offset, start - 1).split(' ')
    if (key !== id || type !== 'blob' || start + +size >= data.length) break
    result.set(id, content(data.subarray(start, start + +size)))
    offset = start + +size + 1
  }
  return result
}

function changed(a?: Entry, b?: Entry) {
  if (a?.hidden || b?.hidden) return false
  if (!a || !b || a.record !== b.record) return true
  if (a.body.hash && b.body.hash) return a.body.hash !== b.body.hash
  return !!a.body.stamp && !!b.body.stamp && a.body.stamp !== b.body.stamp
}

export async function compare(before: Snapshot, after: Snapshot): Promise<ChangeSet> {
  if (before.root !== after.root || before.head !== after.head)
    return { files: [], warning: 'Worktree 或 HEAD 已变化，无法可靠比较本轮变更' }
  const files: FileChange[] = []
  const paths = [...new Set([...before.entries.keys(), ...after.entries.keys()])].filter((path) =>
    changed(before.entries.get(path), after.entries.get(path)),
  )
  const selected = paths.slice(0, 80)
  const ids = new Set<string>()
  for (const path of selected) {
    const a = before.entries.get(path),
      b = after.entries.get(path)
    const dirty = a && b ? undefined : (a ?? b)
    if (dirty?.head && !dirty.body.note) ids.add(dirty.head)
  }
  const heads = await originals(before.root, ids)
  let patchBudget = 28 * 1024
  let remaining = 47 * 1024
  const until = Date.now() + 500
  for (const path of selected) {
    const a = before.entries.get(path),
      b = after.entries.get(path)
    const oid = (a ?? b)?.head
    const clean = oid ? (heads.get(oid) ?? { note: '无法读取基线内容' }) : { text: '' }
    const from = a ? (a.exists ? a.body : { text: '' }) : clean
    const to = b ? (b.exists ? b.body : { text: '' }) : clean
    const existed = a?.exists ?? !!oid,
      exists = b?.exists ?? !!oid
    const status = existed === exists ? 'M' : exists ? 'A' : 'D'
    const file: FileChange = { path, status, before: a?.xy ?? '', after: b?.xy ?? '' }
    const note = a?.body.note ?? b?.body.note ?? from.note ?? to.note
    if (note) {
      file.note = note
    } else if (from.text === to.text) {
      file.note = status === 'M' ? '暂存区或文件属性变化，工作区内容未变' : '空文件'
    } else if (patchBudget < 256 || Date.now() >= until) {
      file.note = limited
    } else {
      const name = /[\r\n\t]/.test(path) ? JSON.stringify(path) : path
      const patch = createTwoFilesPatch(
        existed ? 'a/' + name : '/dev/null',
        exists ? 'b/' + name : '/dev/null',
        from.text!,
        to.text!,
        undefined,
        undefined,
        {
          context: 3,
          timeout: 50,
          maxEditLength: 2000,
          stripTrailingCr: true,
          headerOptions: FILE_HEADERS_ONLY,
        },
      )
      if (!patch) file.note = '差异过大，未生成 Diff'
      else if (!patch.includes('\n@@ ')) file.note = '仅换行符变化'
      else {
        let diff = patch
        const limit = Math.min(14 * 1024, patchBudget)
        while (Buffer.byteLength(JSON.stringify(diff)) > limit)
          diff = diff.slice(0, Math.floor(diff.length * 0.75))
        if (diff.length < patch.length) {
          diff = diff.replace(/[\uD800-\uDBFF]$/, '')
          file.note = 'Diff 已截断'
        }
        file.diff = diff
        patchBudget -= Buffer.byteLength(JSON.stringify(diff))
      }
    }
    remaining -= Buffer.byteLength(JSON.stringify(file)) + 1
    if (remaining < 0) break
    files.push(file)
  }
  const warnings: string[] = []
  if (before.partial || after.partial) warnings.push('部分文件仅比较 Git 状态或元数据，可能遗漏内容变化')
  if (paths.length > files.length)
    warnings.push('共 ' + paths.length + ' 项变更，仅展示前 ' + files.length + ' 项')
  return { files, ...(warnings.length ? { warning: warnings.join('。') } : {}) }
}
