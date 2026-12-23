import { atom, Button, Callout, plugin, read, set, Stack, Text, type OrcaNode } from 'orca'
import type { TapdDetail, TapdItem, TapdWorkspaceOption } from './protocol'

const sending = atom(false)
const error = atom<{ id: string; message: string } | null>(null)
export const flowBusy = () => read(sending)

export function FlowDispatch({
  item,
  detail,
  options,
  selected,
  busy,
}: {
  item: TapdItem
  detail: TapdDetail
  options: TapdWorkspaceOption[]
  selected: string
  busy: boolean
}): OrcaNode {
  const failure = read(error)
  const matches = options.filter((option) => option.selector === selected)
  const workspace = matches.length === 1 ? matches[0] : undefined
  const invalid =
    !!selected && (!workspace || workspace.kind !== 'worktree' || workspace.hostId !== 'local')
  async function forward() {
    if (flowBusy() || busy || invalid) return
    set(sending, true)
    set(error, null)
    try {
      await plugin.request(
        'tapd.flow',
        {
          source: 'tapd',
          kind: item.kind,
          id: item.id,
          title: detail.title || item.title,
          link: detail.link || item.link,
          ...(detail.statusLabel ? { status: detail.statusLabel } : {}),
          ...(detail.priorityLabel ? { priority: detail.priorityLabel } : {}),
          description:
            detail.description.length <= 10000
              ? detail.description
              : detail.description.slice(0, 9900) + '\n（描述已截断，完整内容见 TAPD）',
          ...(workspace ? { workspace: workspace.selector } : {}),
        },
        { timeoutMs: 90000 },
      )
    } catch (e) {
      set(error, {
        id: item.id,
        message: e instanceof Error ? e.message : '无法打开 Orca Flow，请确认插件已启用。',
      })
    } finally {
      set(sending, false)
    }
  }
  return (
    <Stack gap="xs">
      <Button
        variant="outline"
        disabled={!!invalid || busy || flowBusy()}
        onPress={() => void forward()}
      >
        {flowBusy() ? '正在打开发派草稿…' : '发派到 Orca Flow'}
      </Button>
      <Text size="xs" muted>
        {invalid
          ? '请选择唯一的本地 Git 工作树。'
          : workspace
            ? '预填工单和工作区，在 Orca Flow 确认后开始执行。'
            : '将打开工单草稿，请在 Orca Flow 核对工作区。'}
      </Text>
      {failure?.id === item.id ? (
        <Callout tone="danger" title="发派失败">
          {failure.message}
        </Callout>
      ) : null}
    </Stack>
  )
}
