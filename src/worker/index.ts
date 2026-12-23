import type { OrcaWorkerApi } from 'orca/worker'
import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { z } from 'zod'
import { isCommand, workflowSchema, type Workflow } from '../flow'
import { finished, needsAttention, type Run, type Worktree, type Start } from '../protocol'
import { compileFlow } from '../subflows'
import { importCopies, parseTemplate } from '../transfer'
import { statistics } from '../statistics'
import { triggerSpec, type TriggerRecord } from '../triggers'
import { TriggersScheduler } from './triggers'
import { receiveDraft } from './dispatch'
import { templates, tapdTemplate } from '../templates'
import { baseline, catalog, OrcaChat, pathKey, verifyTree, type Chat } from './cli'
import { createRun, fromCheckpoint, Engine, RunCapacityError, type ExecutionTools } from './engine'
import { capture, compare } from './changes'
import { runCommand } from './command'
import { Notices } from './notices'
import { attentionFor, notificationKinds } from '../attention'

const noticeSelection = z.array(z.enum(notificationKinds)).min(1).max(notificationKinds.length)

const startInput = z.object({
  treeId: z.string(),
  flowId: z.string(),
  version: z.int(),
  requirement: z.string().trim().min(1).max(12000),
  fingerprint: z.string(),
  dependencies: z.string().max(8192).optional(),
  commandsConfirmed: z.boolean().optional(),
  checkedInterrupted: z.boolean().optional(),
  checkpoint: z.object({ id: z.string(), revision: z.int(), index: z.int().nonnegative() }).optional(),
})
const controlInput = z.object({
  id: z.string(),
  revision: z.int(),
  action: z.enum(['pause', 'resume', 'stop', 'retry', 'release', 'approve', 'reject']),
  feedback: z.string().max(4000).optional(),
})

async function worktrees(orca: OrcaWorkerApi) {
  const [list, context] = await Promise.all([
    orca.host.call('workspace.list', {}),
    orca.host.call('workspace.readContext', {}),
  ])
  const trees: Worktree[] = list.workspaces
    .filter((w) => w.kind === 'worktree' && w.hostId === 'local')
    .map((w) => ({
      id: w.id,
      name: w.name,
      path: w.path,
      project: w.project || w.path.split(/[\\/]/).at(-1) || w.name,
      branch: (w.branch ?? '').replace(/^refs\/heads\//, ''),
    }))
  const current = trees.find(
    (w) => w.id === context?.workspaceId || w.id === 'worktree:' + context?.workspaceId,
  )
  return { trees, truncated: list.truncated, ...(current ? { active: current.id } : {}) }
}

let stopPolling: (() => void) | undefined
export function deactivate() {
  stopPolling?.()
  stopPolling = undefined
}
export default function activate(orca: OrcaWorkerApi) {
  const lifetime = new AbortController()
  const tick = register(
    orca,
    new OrcaChat(),
    baseline,
    {
      catalog,
      receiveDraft,
      track: async (tree) => {
        const before = await capture(tree)
        return async () => compare(before, await capture(tree))
      },
      command: async (tree, node, signal) => {
        await verifyTree(tree)
        return runCommand(tree.path, node.command, node.timeout, signal)
      },
    },
    lifetime.signal,
  )
  const check = () => void tick().catch(() => orca.log('检查触发器失败，请在触发器页核对记录。'))
  const events = orca.events.on('workspace.changed', check)
  const timer = setInterval(check, 20_000)
  stopPolling = () => {
    lifetime.abort()
    clearInterval(timer)
    events.dispose()
  }
  check()
}

export function register(
  orca: OrcaWorkerApi,
  chat: Chat,
  readBaseline: typeof baseline,
  tools: ExecutionTools & {
    catalog: typeof catalog
    receiveDraft?: () => ReturnType<typeof receiveDraft>
  },
  lifetime = new AbortController().signal,
) {
  const engines = new Map<string, Engine>()
  // Existing 0.1 snapshots retain their original path-based key. New runs never reuse it.
  const storedKeys = new Map<string, string>()
  const keyFor = (id: string) => storedKeys.get(id) ?? 'run.' + id
  const occupied = (tree: Worktree, except?: Engine) =>
    Array.from(engines.values()).some(
      (e) => e !== except && !e.released && pathKey(e.run.tree.path) === pathKey(tree.path),
    )
  const notices = new Notices(orca, lifetime)
  let unreadable = 0
  const pending = () => Array.from(engines.values()).filter((e) => needsAttention(e.run)).length
  let flows: Workflow[] = []
  const changed = (id: string) => orca.panels.post('changed', { id })
  const report = (error: unknown) => orca.log('保存任务失败：' + String(error))
  async function persist(run: Run) {
    // Do not recreate a deleted history entry on a late response.
    if (!engines.has(run.id)) return
    try {
      const text = JSON.stringify(run)
      const encoded = deflateRawSync(text).toString('base64')
      if (encoded.length > 250_000 || Buffer.byteLength(text) > 900_000)
        throw new RunCapacityError(
          '本次任务记录超过存储上限，已停止调度并缩短记录。请核对原会话后释放 Worktree',
        )
      await orca.storage.set(keyFor(run.id), encoded)
      notices.update(run, pending())
    } finally {
      changed(run.id)
    }
  }
  async function restore() {
    const saved = await orca.storage.get('templates')
    flows = saved === null ? templates() : workflowSchema.array().parse(saved)
    if (
      saved !== null &&
      !flows.some((f) => f.id === 'tapd') &&
      !(await orca.storage.get('tapdTemplateRemoved'))
    ) {
      const preset = tapdTemplate()
      if (Buffer.byteLength(JSON.stringify([...flows, preset])) <= 250000) flows.push(preset)
    }
    const selection = noticeSelection.safeParse(await orca.storage.get('notificationKinds'))
    notices.configure((await orca.storage.get('notifications')) !== false, selection.data)
    for (const key of (await orca.storage.keys()).filter((k) => k.startsWith('run.'))) {
      try {
        const value = await orca.storage.get(key)
        if (typeof value !== 'string') throw Error()
        const run: Run = JSON.parse(
          inflateRawSync(Buffer.from(value, 'base64'), { maxOutputLength: 1_000_000 }).toString(),
        )
        run.flow = workflowSchema.parse(run.flow)
        if (
          !run.id ||
          engines.has(run.id) ||
          !run.tree?.path ||
          typeof run.requirement !== 'string' ||
          run.flow.nodes.some((n) => n.kind === 'subflow' && !n.boundary) ||
          !run.flow.nodes.some((n) => n.id === run.current) ||
          !Array.isArray(run.events) ||
          !Array.isArray(run.steps) ||
          run.steps.some(
            (s) =>
              !Array.isArray(s.turns) ||
              !s.turns.length ||
              (s.reviewers &&
                (!Array.isArray(s.reviewers) ||
                  s.reviewers.length < 2 ||
                  s.reviewers.length > 4 ||
                  s.reviewers.some(
                    (r) =>
                      !Array.isArray(r.turns) ||
                      !r.turns.length ||
                      typeof r.output !== 'string' ||
                      typeof r.name !== 'string' ||
                      r.turns.some((t) => typeof t?.input !== 'string'),
                  ) ||
                  new Set(s.reviewers.map((r) => r.sessionId).filter(Boolean)).size !==
                    s.reviewers.filter((r) => r.sessionId).length)),
          )
        )
          throw Error()
        storedKeys.set(run.id, key)
        engines.set(run.id, new Engine(run, chat, persist, report, tools))
      } catch {
        unreadable++
        orca.log('无法读取任务记录 ' + key + '，已保留原数据。')
      }
    }
    notices.count(pending())
    for (const engine of engines.values()) await engine.recover()
  }
  const ready = restore()
  function get(id: string) {
    const engine = engines.get(id)
    if (!engine) throw Error('任务记录不存在或已被删除')
    return engine
  }
  async function selected(id: string) {
    const tree = (await worktrees(orca)).trees.find((w) => w.id === id)
    if (!tree) throw Error('请选择 Orca 列表中的本地 Git Worktree')
    return tree
  }
  orca.panels.handle('worktrees', () => worktrees(orca))
  orca.panels.handle('receiveDraft', async (_, { panel }) => {
    if (panel?.surface !== 'panel' || panel.contributionId !== 'flow') return null
    await ready
    return tools.receiveDraft ? tools.receiveDraft() : null
  })
  orca.panels.handle('statistics', async ({ flowId }) => {
    await ready
    return statistics(
      [...engines.values()].map((e) => e.run),
      flowId,
    )
  })
  orca.panels.handle('catalog', () => tools.catalog())
  orca.panels.handle('notifications', async (input) => {
    await ready
    if ('kinds' in input) {
      const kinds = [...new Set(noticeSelection.parse(input.kinds))]
      await orca.storage.set('notificationKinds', kinds)
      notices.configure(notices.enabled, kinds)
    } else {
      const enabled = z.boolean().parse(input.enabled)
      await orca.storage.set('notifications', enabled)
      notices.configure(enabled)
    }
    changed('notifications')
    return null
  })
  orca.panels.handle('removeRun', async ({ id }) => {
    await ready
    const engine = get(id)
    if (!finished(engine.run.status)) throw Error('仅可删除已结束的任务记录')
    await engine.settled()
    if (!engine.released) throw Error('任务尚未保存完成，请先处理原任务')
    await orca.storage.delete(keyFor(id))
    engines.delete(id)
    notices.forget(id)
    storedKeys.delete(id)
    changed(id)
    return null
  })
  orca.panels.handle('preview', async ({ treeId }) => readBaseline(await selected(treeId)))
  orca.panels.handle('library', async () => {
    await ready
    return {
      flows,
      notifications: notices.enabled,
      notificationKinds: notices.kinds,
      unreadable,
      runs: Array.from(engines.values(), ({ run: r }) => ({
        id: r.id,
        treeId: r.tree.id,
        workspace: r.tree.project + ' / ' + r.tree.name,
        title: r.requirement.slice(0, 60),
        flowName: r.flow.name,
        createdAt: r.createdAt,
        ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
        ...(r.blocked ? { blocked: r.blocked } : {}),
        ...(needsAttention(r) ? { attention: attentionFor(r) } : {}),
        nodeName: r.flow.nodes.find((n) => n.id === r.current)!.name,
        attempt:
          r.steps.filter((s) => s.nodeId === r.current).length +
          (r.steps.at(-1)?.nodeId === r.current ? 0 : 1),
        status: r.status,
        revision: r.revision,
      })).sort((a, b) => b.createdAt - a.createdAt),
    }
  })
  let saving = Promise.resolve()
  function updateTemplates(id: string, update: () => Workflow[]) {
    const pending = saving.then(async () => {
      const next = update()
      if (Buffer.byteLength(JSON.stringify(next)) > 250000) throw Error('模板超出 Orca 单项存储上限')
      if (id === 'tapd' && !next.some((f) => f.id === 'tapd'))
        await orca.storage.set('tapdTemplateRemoved', true)
      await orca.storage.set('templates', next)
      flows = next
      changed(id)
    })
    saving = pending.catch(() => {})
    return pending
  }
  orca.panels.handle('remove', async ({ id, version }) => {
    await ready
    await updateTemplates(id, () => {
      if (!flows.some((f) => f.id === id && f.version === version))
        throw Error('流程已变化，请刷新后再试')
      const owner = flows.find(
        (f) => f.id !== id && f.nodes.some((n) => n.kind === 'subflow' && n.flowId === id),
      )
      if (owner) throw Error('「' + owner.name + '」正在引用此模板，请先移除引用')
      return flows.filter((f) => f.id !== id)
    })
    return null
  })
  orca.panels.handle('importTemplates', async (input) => {
    await ready
    const file = parseTemplate(z.string().parse(input.text))
    let root: Workflow
    // Assign names against the latest library inside the existing write queue.
    // Save the full graph in one storage operation, without touching any run.
    await updateTemplates('templates', () => {
      const copies = importCopies(file, flows)
      root = copies[0]
      return [...flows, ...copies]
    })
    return root!
  })
  orca.panels.handle('save', async (input) => {
    await ready
    const flow = workflowSchema.parse(input)
    if (flow.nodes.some((n) => n.kind === 'subflow' && (n.boundary || n.refVersion != null)))
      throw Error('执行快照中的子流程边界不能作为模板保存')
    await updateTemplates(flow.id, () => {
      const found = flows.find((f) => f.id === flow.id)
      if ((found?.version ?? 0) !== flow.version)
        throw Error('流程已在其他窗口修改，请重新打开或另存副本')
      flow.version++
      return found ? flows.map((f) => (f.id === flow.id ? flow : f)) : [...flows, flow]
    })
    return flow
  })
  function resolveFlow(id: string, version: number) {
    const template = flows.find((f) => f.id === id)
    if (!template || template.version !== version) throw Error('流程版本已变化，请重新选择')
    return compileFlow(template, flows)
  }
  const signature = (flow: Workflow) =>
    createHash('sha256')
      .update(JSON.stringify(workflowSchema.parse(flow)))
      .digest('hex')
  async function prepare(params: Start, signal: AbortSignal, trigger?: TriggerRecord) {
    await ready
    if (unreadable && !params.checkedInterrupted)
      throw Error('有任务记录无法恢复，请先核实目录没有遗留任务')
    const tree = await selected(params.treeId)
    if (
      trigger &&
      (pathKey(tree.path) !== pathKey(trigger.tree.path) || tree.branch !== trigger.tree.branch)
    )
      throw Error('Worktree 或分支已变化')
    const state = await readBaseline(tree)
    if (params.fingerprint !== state.fingerprint)
      throw Error('Worktree 状态已变化，请刷新并核对启动基线')
    const source = params.checkpoint ? get(params.checkpoint.id) : undefined
    if (
      source &&
      (!source.released ||
        source.run.revision !== params.checkpoint!.revision ||
        source.run.tree.id !== tree.id ||
        pathKey(source.run.tree.path) !== pathKey(tree.path) ||
        source.run.tree.branch !== tree.branch)
    )
      throw Error('原任务、Worktree 或分支已变化，无法从该断点继续')
    const { flow, dependencies } = source
      ? { flow: source.run.flow, dependencies: '' }
      : resolveFlow(params.flowId, params.version)
    if (flow.id !== params.flowId || flow.version !== params.version)
      throw Error('流程版本已变化，请重新选择')
    if (trigger ? signature(flow) !== trigger.signature : dependencies !== (params.dependencies ?? ''))
      throw Error('流程或子流程已变化，请重新核对后再试')
    if (flow.nodes.some(isCommand) && !params.commandsConfirmed)
      throw Error('请核对并确认本次任务允许执行的本地命令')
    signal.throwIfAborted()
    return { tree, state, flow, source, params }
  }
  async function begin(
    { tree, state, flow, source, params }: Awaited<ReturnType<typeof prepare>>,
    triggerId?: string,
  ) {
    if (occupied(tree)) throw Error('该 Worktree 正在执行其他任务，请先处理原任务')
    const run = source
      ? fromCheckpoint(source.run, params.checkpoint!.index, tree, state)
      : createRun(flow, tree, state, params.requirement)
    if (triggerId)
      run.events.push({ time: run.createdAt, message: '触发器启动 · ' + triggerId.slice(1, 9) })
    const engine = new Engine(run, chat, persist, report, tools)
    // Claim the path before yielding, including for two simultaneous Start requests.
    engines.set(run.id, engine)
    try {
      await engine.start()
    } catch (e) {
      engines.delete(run.id)
      throw e
    }
    return structuredClone(run)
  }
  orca.panels.handle('start', async (input, { signal }) => {
    return begin(await prepare(startInput.parse(input), signal))
  })
  const scheduler = new TriggersScheduler({
    storage: orca.storage,
    changed: () => changed('triggers'),
    inspect: async (record) => {
      if (unreadable) throw Error('有任务记录无法恢复，请先核实目录')
      const tree = await selected(record.tree.id)
      const baseline = await readBaseline(tree)
      const { flow } = resolveFlow(record.flowId, record.version)
      return { tree, baseline, version: flow.version, signature: signature(flow) }
    },
    launch: async (record, baseline) => {
      const prepared = await prepare(
        {
          treeId: record.tree.id,
          flowId: record.flowId,
          version: record.version,
          requirement: record.requirement,
          fingerprint: baseline.fingerprint,
          commandsConfirmed: record.commandsConfirmed,
        },
        lifetime,
        record,
      )
      lifetime.throwIfAborted()
      return (await begin(prepared, record.id)).id
    },
  })
  orca.panels.handle('triggers', async () => {
    await ready
    return scheduler.list()
  })
  orca.panels.handle('triggerControl', async (input) => {
    await ready
    return scheduler.control(input)
  })
  orca.panels.handle('createTrigger', async (input, { signal }) => {
    if (input.authorized !== true || input.checkpoint) throw Error('请明确授权当前流程的自动执行')
    const spec = triggerSpec.parse(input.spec)
    const { tree, state, flow, params } = await prepare(startInput.parse(input), signal)
    if (unreadable) throw Error('仍有无法恢复的记录，不能自动执行')
    return scheduler.create(
      {
        tree,
        flowName: flow.name,
        flowId: flow.id,
        version: flow.version,
        signature: signature(flow),
        requirement: params.requirement,
        commandsConfirmed: !!params.commandsConfirmed,
        spec,
      },
      state,
    )
  })
  orca.panels.handle('run', async ({ id }) => {
    await ready
    return structuredClone(get(id).run)
  })
  orca.panels.handle('control', async (input) => {
    await ready
    const control = controlInput.parse(input)
    const engine = get(control.id)
    if (!['stop', 'release', 'pause'].includes(control.action) && occupied(engine.run.tree, engine))
      throw Error('该 Worktree 还有未结束任务，请先停止或释放冲突任务')
    await engine.control(control)
    return structuredClone(engine.run)
  })
  return async () => {
    await ready
    if (!lifetime.aborted) await scheduler.tick()
  }
}
