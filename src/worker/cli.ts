import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { validSkill, type AgentNode } from '../flow'
import type { Baseline, Worktree, Catalog } from '../protocol'

export function orcaCommand() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  if (process.platform === 'win32') {
    const candidates = [
      join(process.execPath, '..', 'resources', 'bin', 'orca.exe'),
      join(process.env.LOCALAPPDATA ?? '', 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
    ]
    return candidates.find((p) => existsSync(p)) ?? 'orca.exe'
  }
  return process.platform === 'linux' ? 'orca-ide' : 'orca'
}

// Never let prompt text, a file name or a workspace path go through a shell.
function execute(file: string, args: string[], acceptEnvelope = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && !(acceptEnvelope && stdout.trim().startsWith('{'))) {
          const detail = stderr.trim().slice(0, 400) || (err.killed ? '命令超时' : String(err.code))
          reject(Error((file === 'git' ? 'Git' : 'Orca CLI') + ' 调用失败：' + detail))
        } else resolve(stdout)
      },
    )
  })
}

export type Command = (args: string[]) => Promise<unknown>
export const command: Command = async (args) => {
  const raw = await execute(orcaCommand(), [...args, '--environment', 'local', '--json'], true)
  let reply
  try {
    reply = JSON.parse(raw)
  } catch {
    throw Error('Orca CLI 未返回有效 JSON')
  }
  if (!reply.ok) {
    const e = reply.error
    const id = e?.data?.requestId ?? e?.data?.operationId
    throw Error((e?.code ?? 'Orca CLI') + ' · ' + (e?.message ?? '未知错误') + (id ? ' · ID ' + id : ''))
  }
  return reply.result
}

const normalize = (s: string) =>
  process.platform === 'win32' ? s.replaceAll('\\', '/').toLowerCase() : s
export function pathKey(path: string) {
  return normalize(path).replace(/\/$/, '')
}
const worktreeResult = z.object({
  worktree: z.object({
    id: z.string(),
    hostId: z.literal('local'),
    path: z.string(),
    isBare: z.literal(false),
    branch: z.string(),
    head: z.string(),
    isArchived: z.boolean(),
  }),
})
export async function resolveTree(tree: Worktree, cli = command) {
  const selector = tree.id.startsWith('identity:') ? tree.id : 'path:' + tree.path
  const raw = await cli(['worktree', 'show', '--worktree', selector])
  const parsed = worktreeResult.safeParse(raw)
  if (!parsed.success) throw Error('只支持 Orca 已有的本地 Git Worktree')
  const w = parsed.data.worktree
  if (
    w.isArchived ||
    pathKey(w.path) !== pathKey(tree.path) ||
    w.branch.replace(/^refs\/heads\//, '') !== tree.branch
  )
    throw Error('Worktree 路径或分支已变化，请刷新后重试')
  return w
}

export async function verifyTree(tree: Worktree) {
  await resolveTree(tree)
  const git = (...args: string[]) =>
    execute('git', [
      '--no-optional-locks',
      '-C',
      tree.path,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.quotePath=false',
      ...args,
    ])
  const root = (await git('rev-parse', '--show-toplevel')).trimEnd()
  if (pathKey(root) !== pathKey(tree.path)) throw Error('所选目录不是 Git Worktree 根目录')
  const branch = (await git('branch', '--show-current')).trimEnd()
  if (branch !== tree.branch) throw Error('Git 分支已变化，请刷新后重试')
  return git
}
export async function baseline(tree: Worktree): Promise<Baseline> {
  const git = await verifyTree(tree)
  const status = await git('status', '--porcelain=v1', '--no-renames', '--untracked-files=all')
  const changes = status.split(/\r?\n/).filter(Boolean)
  const heads = await git('rev-parse', '--verify', 'HEAD').catch(async () => {
    // An unborn branch has no HEAD. Do not turn other Git errors into an empty baseline.
    const check = await git('status', '--porcelain=v2', '--branch', '--untracked-files=no')
    if (!check.includes('# branch.oid (initial)')) throw Error('无法读取 Git HEAD')
    return '(initial)'
  })
  const head = heads.trim()
  return {
    head,
    branch: tree.branch,
    changes: changes.slice(0, 80).map((s) => s.slice(0, 240)),
    total: changes.length,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([tree.id, tree.path, tree.branch, head, status]))
      .digest('hex'),
  }
}

const nonempty = z.string().min(1)
const skillList = z.object({
  skills: z.array(
    z.object({
      name: nonempty,
      description: z.string().nullish(),
      providers: z.array(z.string()),
    }),
  ),
})
const modelList = z.object({
  agent: z.literal('codex'),
  models: z.array(z.object({ id: nonempty, efforts: z.array(z.object({ value: nonempty })).nullish() })),
})

export async function catalog(cli = command): Promise<Catalog> {
  const [skills, models] = await Promise.allSettled([
    cli(['skills', 'installed']).then((value) => skillList.parse(value).skills),
    cli(['agent', 'models', '--agent', 'codex']).then((value) => modelList.parse(value).models),
  ])
  const result: Catalog = { skills: [], models: [], warnings: [] }
  if (skills.status === 'fulfilled') {
    const seen = new Set<string>()
    for (const { name, providers, description } of skills.value) {
      if (
        !providers.some((p) => p === 'codex' || p === 'agent-skills') ||
        !validSkill.test(name) ||
        name.length > 128 ||
        seen.has(name)
      )
        continue
      seen.add(name)
      result.skills.push({ name, description: description?.slice(0, 240) ?? '' })
    }
  } else result.warnings.push('未能读取本机 Skill，可手动添加名称。')
  if (models.status === 'fulfilled') {
    result.models = models.value.map((m) => ({
      id: m.id,
      efforts: m.efforts?.map((e) => e.value) ?? [],
    }))
  } else result.warnings.push('未能读取 Codex 模型，请检查 Orca 或使用默认模型。')
  return result
}
const location = z.object({
  orcaSessionId: nonempty,
  kind: z.literal('chat'),
  places: z
    .array(
      z.object({
        worktreeId: nonempty,
        hostId: z.literal('local'),
        agent: z.literal('codex'),
        state: z.string(),
      }),
    )
    .length(1),
})
const launchResult = z.object({
  worktreeId: nonempty,
  outcome: z.object({ kind: z.literal('structured'), sessionId: nonempty }),
})
const sendResult = z.object({
  status: z.literal('accepted'),
  receipt: z.object({ kind: z.literal('chat'), orcaSessionId: nonempty, requestId: nonempty }),
})
const waitResult = z.object({
  requestId: nonempty,
  orcaSessionId: nonempty.optional(),
  status: nonempty,
  turn: z.string().optional(),
  outcome: z.string().optional(),
  blockedOn: z.string().optional(),
})
const history = z.object({
  orcaSessionId: nonempty,
  kind: z.literal('chat'),
  agent: z.literal('codex'),
  state: z.string().optional(),
  entries: z.array(
    z.object({
      kind: nonempty,
      role: z.string().optional(),
      text: z.string().optional(),
      shortened: z.boolean().optional(),
    }),
  ),
})
const address = (id: string) => 'orca_session_id:' + id
export type Poll = { done: true; output: string } | { done: false; blocked?: string }
export interface Chat {
  launch(tree: Worktree, settings?: Pick<AgentNode, 'model' | 'effort'>): Promise<string>
  checkBinding(tree: Worktree, session: string): Promise<void>
  send(session: string, input: string): Promise<string>
  poll(session: string, request: string, input: string): Promise<Poll>
}

export class OrcaChat implements Chat {
  constructor(private cli: Command = command) {}
  async checkBinding(tree: Worktree, session: string) {
    const w = await resolveTree(tree, this.cli)
    const result = location.safeParse(await this.cli(['agent', 'show', address(session)]))
    if (
      !result.success ||
      result.data.orcaSessionId !== session ||
      result.data.places[0].worktreeId !== w.id
    )
      throw Error('原 Codex 会话已关闭或不属于所选 Worktree，未发送新消息')
    if (result.data.places[0].state !== 'done') throw Error('原 Codex 会话尚未空闲，请在会话结束后重试')
  }
  async launch(tree: Worktree, { model, effort }: Pick<AgentNode, 'model' | 'effort'> = {}) {
    if (effort && !model) throw Error('指定思考强度前需要选择模型')
    const w = await resolveTree(tree, this.cli)
    const value = await this.cli([
      'agent',
      'launch',
      '--agent',
      'codex',
      '--surface',
      'chat',
      '--worktree',
      'id:' + w.id,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ])
    const parsed = launchResult.safeParse(value)
    if (!parsed.success || parsed.data.worktreeId !== w.id)
      throw Error('未能在所选 Worktree 打开独立 Codex Chat，已阻止发送')
    return parsed.data.outcome.sessionId
  }
  async send(session: string, input: string) {
    const sent = sendResult.safeParse(await this.cli(['agent', 'send', address(session), input]))
    if (!sent.success || sent.data.receipt.orcaSessionId !== session)
      throw Error('无法确认消息回执，请检查原会话，不会自动重发')
    return sent.data.receipt.requestId
  }
  async poll(session: string, request: string, input: string): Promise<Poll> {
    const wait = waitResult.parse(await this.cli(['agent', 'wait', request, '--timeout', '4']))
    if (wait.requestId !== request || (wait.orcaSessionId && wait.orcaSessionId !== session))
      throw Error('会话或请求 ID 不匹配')
    if (wait.status === 'timed_out') {
      if (wait.blockedOn)
        return {
          done: false,
          blocked: wait.blockedOn === 'permission' ? '等待 Orca 会话授权' : '请在 Orca 会话中回答问题',
        }
      return { done: false }
    }
    if (wait.status !== 'done' || wait.outcome !== 'success' || wait.turn !== 'own')
      throw Error(
        '无法确认本次独立请求成功：' +
          [wait.status, wait.outcome, wait.turn].filter(Boolean).join(' / '),
      )
    const data = history.parse(await this.cli(['agent', 'read', address(session), '--limit', '100']))
    const messages = data.entries.filter((e) => e.kind === 'message')
    const user = messages.findLast((e) => e.role === 'user')
    const answer = messages.at(-1)
    if (
      data.orcaSessionId !== session ||
      data.state !== 'done' ||
      !user ||
      user.shortened ||
      user.text?.trim() !== input.trim() ||
      answer?.role !== 'assistant' ||
      !answer.text?.trim() ||
      answer.shortened
    ) {
      throw Error('无法将完整回复与本次输入对应，请核对原会话后再读取')
    }
    return { done: true, output: answer.text }
  }
}
