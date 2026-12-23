import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

for (const kind of ['bug', 'story'] as const) {
  test('发派 ' + kind + ' 仅传递工作项和所选工作树，保留原派单入口', async () => {
    const work = {
      kind,
      id: '123456',
      title: '发派测试',
      status: 'new',
      statusLabel: '新建',
      priority: 'high',
      priorityLabel: '高',
      owner: 'test',
      modifiedAt: 1,
      modified: '',
      created: '',
      link:
        'https://www.tapd.cn/1234/' +
        (kind === 'bug' ? 'bugtrace/bugs' : 'prong/stories') +
        '/view/123456',
    }
    const path = 'path:/demo'
    let payload: unknown
    let direct = 0
    const host = mockHost({
      settings: { workspaceId: '1234', owner: 'test' },
      requests: {
        'tapd.list': () => ({
          ok: true,
          items: [work],
          hasToken: true,
          workspaceId: '1234',
          workspaceName: 'demo',
          owner: 'test',
          onlyOpen: true,
          counts: [],
          openCount: 1,
          fetchedAt: 1,
        }),
        'tapd.detail': () => ({
          ...work,
          ok: true,
          creator: 'test',
          comments: [],
          description: '仅用于验证',
        }),
        'tapd.workspaces': () => ({
          target: path,
          workspaces: [
            { selector: path, label: 'demo', detail: '/demo', hostId: 'local', kind: 'worktree' },
            {
              selector: 'path:/remote',
              label: 'remote',
              detail: '/remote',
              hostId: 'ssh:example',
              kind: 'worktree',
            },
          ],
        }),
        'tapd.dispatch': () => {
          direct++
          return { ok: true, sessionId: 'unexpected' }
        },
        'tapd.flow': (input: unknown) => {
          payload = input
          return { queued: true }
        },
      },
    })
    const view = await mount(panel, { host })
    await view.press({ text: /发派测试/ })
    await view.settled()
    assert.ok(view.find({ text: '一键派单', type: 'Button' }))
    await view.select({ label: '派单到工作区' }, 'path:/remote')
    assert.equal(view.find({ text: '发派到 Orca Flow', type: 'Button' })?.disabled, true)
    await view.select({ label: '派单到工作区' }, path)
    await view.press({ text: '发派到 Orca Flow' })
    await view.settled()
    assert.equal(direct, 0)
    assert.deepEqual(payload, {
      source: 'tapd',
      kind,
      id: work.id,
      title: work.title,
      link: work.link,
      priority: '高',
      status: '新建',
      description: '仅用于验证',
      workspace: path,
    })
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
    await view.unmount()
  })
}
