import type { OrcaWorkerApi } from 'orca/worker'
import type { PluginRequests, PluginRequestArgs, PluginRequestOutput } from 'orca/host'
import type { Chat } from '../src/worker/cli'
import type { ExecutionTools } from '../src/worker/engine'
import { register } from '../src/worker'
import type { TaskDraft } from '../src/dispatch'
import type { Baseline } from '../src/protocol'

export const state = {
  head: 'abc12345',
  branch: 'main',
  changes: [' M example.ts'],
  total: 1,
  fingerprint: 'before',
}
export const start = {
  treeId: 'tree',
  flowId: 'quick',
  version: 1,
  requirement: '修复错误',
  fingerprint: 'before',
}
export function host(
  chat: Chat,
  post: () => void = () => {},
  storage = new Map<string, unknown>(),
  tools: ExecutionTools & {
    receiveDraft?: () => Promise<TaskDraft | null>
    readBaseline?: () => Promise<Baseline>
    surface?: 'panel' | 'editor'
    lifetime?: AbortSignal
  } = {},
  observe?: (key: string, input: unknown) => void,
) {
  type Handler = (
    p: unknown,
    ctx: { signal: AbortSignal; panel: { surface: string; contributionId: string } },
  ) => Promise<unknown>
  const methods = new Map<string, Handler>()
  const tree = {
    id: 'tree',
    name: 'main',
    kind: 'worktree',
    hostId: 'local',
    path: '/demo',
    project: 'Demo',
    branch: 'main',
  }
  const api = {
    panels: {
      handle: (key: string, fn: Handler) => methods.set(key, fn),
      post,
    },
    storage: {
      keys: async () => [...storage.keys()],
      get: async (k: string) => storage.get(k) ?? null,
      set: async (k: string, v: unknown) => {
        storage.set(k, structuredClone(v))
      },
      delete: async (k: string) => {
        storage.delete(k)
      },
    },
    host: {
      call: async (key: string, input: unknown) => {
        observe?.(key, input)
        return key === 'workspace.list'
          ? {
              workspaces: [tree, { ...tree, id: 'other', name: 'other', path: '/another' }],
              truncated: false,
            }
          : key === 'workspace.readContext'
            ? { workspaceId: tree.id }
            : { ok: true, delivered: true }
      },
    },
    log: () => {},
  }
  const tick = register(
    api as unknown as OrcaWorkerApi,
    chat,
    tools.readBaseline ?? (async () => state),
    {
      ...tools,
      catalog: async () => ({
        skills: [
          { name: 'code-review', description: 'Review the code' },
          { name: 'tdd', description: 'Test first' },
        ],
        models: [{ id: 'demo-codex', efforts: ['low', 'high'] }],
        warnings: [],
      }),
    },
    tools.lifetime,
  )
  async function request<K extends keyof PluginRequests>(key: K, ...args: PluginRequestArgs<K>) {
    return structuredClone(
      await methods.get(key)!(structuredClone(args[0]), {
        signal: new AbortController().signal,
        panel: { surface: tools.surface ?? 'panel', contributionId: 'flow' },
      }),
    ) as PluginRequestOutput<K>
  }
  return Object.assign(request, { tick })
}
