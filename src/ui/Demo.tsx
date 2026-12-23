import { useEffect, useState } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { ArrowRight, RotateCcw } from 'lucide-react'
import { templates } from '../templates'
import type { Run } from '../protocol'
import { createRun, Engine } from '../worker/engine'
import { Monitor } from './Monitor'
import './demo.css'

const problem = JSON.stringify({
  verdict: 'changes_requested',
  summary: '空列表仍会产生 NaN。',
  issues: [
    {
      severity: 'P1',
      file: 'src/progress.ts',
      line: 2,
      description: '总数为零时仍然执行除法。',
      suggestion: '先判断总数，空列表直接返回 0。',
    },
  ],
})
const pass = JSON.stringify({
  verdict: 'pass',
  summary: '已核对空列表和正常进度。0/0 返回 0%，1/4 返回 25%，可以验收。',
  issues: [],
})

function response(node: string, attempt: number) {
  if (node === 'review') return attempt === 1 ? problem : pass
  if (attempt === 1) return '对完成比例取整，1/4 显示为 25%。'
  return attempt === 2
    ? '已增加空列表判断，补测 0/0 和 1/4。'
    : '按补充意见重新检查了示例，保留空列表保护。'
}

function patch(attempt: number) {
  const lines = [
    'return done / total * 100',
    'return Math.round(done / total * 100)',
    'return total === 0 ? 0 : Math.round(done / total * 100)',
  ]
  return {
    files: [
      {
        path: 'src/progress.ts',
        status: 'M' as const,
        before: attempt === 1 ? '' : ' M',
        after: ' M',
        diff: [
          '--- a/src/progress.ts',
          '+++ b/src/progress.ts',
          '@@ -2 +2 @@',
          '-  ' + lines[attempt - 1],
          '+  ' + lines[attempt],
        ].join('\n'),
      },
    ],
  }
}

function hint(run: Run) {
  const step = run.steps.at(-1)
  if (run.status === 'completed')
    return '验收完成。回到流程模板，选择「开发与人工验收」即可处理真实任务。'
  if (run.status === 'waiting')
    return '查看交付报告。复审已通过，但“补测”只是开发回复，没有独立测试记录。核对后可退回或同意。'
  if (run.current === 'review')
    return step?.attempt === 1
      ? '初版只处理了取整。独立审查会发现空列表仍显示 NaN%，并要求返工。'
      : '开发已补上空列表判断。独立审查会再次检查边界情况。'
  if (step?.attempt === 2) return '审查发现 P1 问题。流程已把意见带回原开发会话，无需手动转述。'
  if (step && step.attempt > 2) return '你退回了这次修改。开发会话会带上补充意见再次检查。'
  return '目标是让空列表显示 0%。从第一版修改开始，观察审查如何发现遗漏。'
}

function Session({ close, replay }: { close: () => void; replay: () => void }) {
  const [run, display] = useState<Run>()
  const [next, advance] = useState<() => void>()
  const [engine] = useState(() => {
    // Use the real scheduler with a fixed graph and in-memory ports only.
    // No workspace, CLI, command runner, persistent record or host request.
    const state = createRun(
      templates().find((f) => f.id === 'acceptance')!,
      { id: 'demo', name: 'main', path: '示例目录', project: '进度看板', branch: 'main' },
      { head: 'demo', branch: 'main', total: 0, changes: [], fingerprint: 'demo' },
      '修复空列表显示 NaN% 的问题',
    )
    return new Engine(
      state,
      {
        launch: async () => 'demo-' + state.current,
        checkBinding: async () => {},
        send: async () => 'demo-' + state.steps.length,
        poll: () =>
          new Promise((resolve) => {
            const step = state.steps.at(-1)!
            advance(() => () => {
              advance(undefined)
              resolve({ done: true, output: response(step.nodeId, step.attempt) })
            })
          }),
      },
      async (snapshot) => display(snapshot),
      undefined,
      {
        track: async () => {
          const step = state.steps.at(-1)!
          return async () =>
            step.nodeId === 'agent' && step.attempt <= 2 ? patch(step.attempt) : { files: [] }
        },
      },
    )
  })
  useEffect(() => {
    void engine.start()
  }, [engine])
  if (!run) return null
  const attempt = run.steps.at(-1)?.attempt ?? 1
  return (
    <ReactFlowProvider>
      <Monitor
        run={run}
        back={close}
        control={(input) => engine.control(input)}
        guide={
          <section className="demo-guide">
            <div role="status">
              <strong>模拟体验 · 不调用 Codex，不修改文件</strong>
              <p>{hint(run)}</p>
            </div>
            <div className="row">
              {next && (
                <button className="primary" onClick={next}>
                  {run.current === 'agent'
                    ? attempt === 1
                      ? '提交初版'
                      : '提交返工'
                    : attempt === 1
                      ? '查看审查结果'
                      : '完成复审'}
                  <ArrowRight />
                </button>
              )}
              {run.status === 'completed' && (
                <button className="accent" onClick={replay}>
                  <RotateCcw />
                  再体验一次
                </button>
              )}
              <button onClick={close}>退出示例</button>
            </div>
          </section>
        }
      />
    </ReactFlowProvider>
  )
}

export function Demo({ close }: { close: () => void }) {
  const [id, reset] = useState(0)
  return <Session key={id} close={close} replay={() => reset(id + 1)} />
}
