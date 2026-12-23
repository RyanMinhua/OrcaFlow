import { useMemo, useRef, useState } from 'react'
import { Download, FileUp, Import } from 'lucide-react'
import { isCommand, type Workflow } from '../flow'
import { exportTemplate, maxFileBytes, parseTemplate, type TemplateFile } from '../transfer'
import { Dialog, message } from './common'
import './transfer.css'

export type TransferRequest = { flow: Workflow } | { text: string }

function Preview({ file }: { file: TemplateFile }) {
  const nodes = file.flows.flatMap((f) => f.nodes)
  const commands = nodes.filter(isCommand)
  const skills = new Set(
    nodes.flatMap((n) =>
      n.kind === 'review'
        ? [...(n.skills ?? []), ...(n.reviewers ?? []).flatMap((r) => r.skills ?? [])]
        : n.kind === 'agent'
          ? (n.skills ?? [])
          : [],
    ),
  )
  return (
    <section className="file-preview">
      <h3>{file.flows[0].name}</h3>
      <p>{file.flows[0].description}</p>
      <p>
        子流程 · {file.flows.length - 1}　
        {file.flows
          .slice(1)
          .map((f) => f.name)
          .join('、')}
      </p>
      <p>
        Skill · {skills.size}　{[...skills].map((name) => '$' + name).join('、')}
      </p>
      <strong>本地命令 · {commands.length}</strong>
      {commands.map((n, i) => (
        <div key={i}>
          <small>
            {n.name} · 超时 {n.timeout} 秒
          </small>
          <pre>{n.command}</pre>
        </div>
      ))}
      <details>
        <summary>核对提示词、模型和节点配置</summary>
        {file.flows.map((flow) => (
          <div key={flow.id}>
            <h4>{flow.name}</h4>
            {flow.nodes.map((n) => (
              <div key={n.id}>
                {'prompt' in n && (
                  <>
                    <small>
                      {n.name}　{'model' in n && n.model}
                    </small>
                    <pre>{n.prompt}</pre>
                  </>
                )}
                {n.kind === 'agent' && n.again && (
                  <>
                    <small>返工</small>
                    <pre>{n.again}</pre>
                  </>
                )}
                {n.kind === 'review' &&
                  n.reviewers?.map((r) => (
                    <div key={r.name}>
                      <small>
                        {r.name}　{r.model}
                      </small>
                      <pre>{r.prompt}</pre>
                    </div>
                  ))}
              </div>
            ))}
          </div>
        ))}
      </details>
    </section>
  )
}

export function Transfer({
  request,
  library,
  close,
  imported,
}: {
  request: TransferRequest
  library: Workflow[]
  close: () => void
  imported: (flow: Workflow) => void
}) {
  const exporting = 'flow' in request
  // Freeze the exact export that was previewed even if another tab edits a subflow.
  const [initial] = useState(() => {
    try {
      return { text: exporting ? exportTemplate(request.flow, library) : request.text }
    } catch (e) {
      return { text: '', error: message(e) }
    }
  })
  const [text, setText] = useState(initial.text)
  const [error, fail] = useState(initial.error ?? '')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const preview = useMemo(() => {
    if (!text.trim()) return {}
    try {
      return { file: parseTemplate(text) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [text])
  const file = preview.file
  async function choose(source: File) {
    setBusy(true)
    fail('')
    setText('')
    try {
      if (source.size > maxFileBytes) throw Error('模板文件不能超过 1 MiB')
      setText(await source.text())
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    if (busy || !file) return
    setBusy(true)
    fail('')
    try {
      if (exporting) {
        if (!orca.files) throw Error('当前窗口不支持保存，请复制下方 JSON 并另存为 .orcaflow 文件。')
        const name = file.flows[0].name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        const result = await orca.files.saveAs({
          suggestedName: 'OrcaFlow-' + name + '.orcaflow',
          mimeType: 'application/json',
          data: text,
        })
        if (result.status === 'saved') close()
      } else {
        imported(await orca.plugin.request('importTemplates', { text: JSON.stringify(file) }))
      }
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={exporting ? '导出流程' : '导入流程'} onClose={close} busy={busy}>
      <div className="transfer">
        {exporting ? (
          <p>仅分享模板和引用的子流程。请先检查提示词、命令等配置中是否包含密钥或私人路径。</p>
        ) : (
          <>
            <p>
              选择 .orcaflow 文件或粘贴 JSON。确认后另存为新模板，同名自动改名。不会启动任务或导入授权。
            </p>
            <input
              ref={input}
              type="file"
              hidden
              accept=".orcaflow,.json,application/json"
              onChange={(e) => {
                const source = e.target.files?.[0]
                e.target.value = ''
                if (source) void choose(source)
              }}
            />
            <button disabled={busy} onClick={() => input.current?.click()}>
              <FileUp />
              选择文件
            </button>
          </>
        )}
        {!exporting && !file && (
          <textarea
            aria-label="模板 JSON"
            rows={4}
            disabled={busy}
            placeholder="粘贴完整的模板 JSON"
            value={text}
            onChange={(e) => {
              fail('')
              setText(e.target.value)
            }}
          />
        )}
        {file && (
          <>
            <Preview file={file} />
            <details>
              <summary>查看完整 JSON</summary>
              <textarea
                aria-label="文件内容"
                readOnly
                rows={5}
                value={text}
                onFocus={(e) => e.target.select()}
              />
            </details>
            {!exporting && (
              <small>请核对所有提示词及命令。执行时会以当前用户的权限运行已确认的本地命令。</small>
            )}
          </>
        )}
        {(error || preview.error) && (
          <p role="alert" className="notice">
            {error || preview.error}
          </p>
        )}
      </div>
      <footer>
        {!exporting && file && (
          <button
            className="quiet"
            disabled={busy}
            onClick={() => {
              fail('')
              setText('')
            }}
          >
            清空
          </button>
        )}
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary" disabled={!file || busy} onClick={() => void confirm()}>
          {exporting ? <Download /> : <Import />}
          {exporting ? '保存文件' : '确认导入'}
        </button>
      </footer>
    </Dialog>
  )
}
