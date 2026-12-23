import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlowProvider } from '@xyflow/react'
import { RefreshCw, X } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import './style.css'
import { uid, type Workflow } from '../flow'
import { finished, type Library, type Run } from '../protocol'
import { Brand, message } from './common'
import { Editor } from './Editor'
import { Home, type Tab } from './Home'
import type { TaskDraft } from '../dispatch'
import { Launch } from './Launch'
import { Monitor } from './Monitor'
import { Demo } from './Demo'
import { Transfer, type TransferRequest } from './Transfer'

function App() {
  const [data, update] = useState<Library>()
  const [editing, edit] = useState<Workflow>()
  const [transfer, setTransfer] = useState<TransferRequest>()
  const [demo, showDemo] = useState(false)
  const [run, watch] = useState<Run>()
  const [tab, switchTab] = useState<Tab>('templates')
  const [launch, request] = useState<{ flowId: string; index?: number; draft?: TaskDraft }>()
  const [incoming, queue] = useState<TaskDraft>()
  const [error, fail] = useState('')
  const serial = useRef(0)
  const active = run?.id
  useEffect(() => {
    if (document.body.hasAttribute('data-panel') || !orca.document) return
    // Files are import candidates only. Never sync them with the private library.
    void orca.document
      .get()
      .then(({ content }) => {
        if (content?.kind === 'text' && content.text.trim()) setTransfer({ text: content.text })
      })
      .catch((e) => fail(message(e)))
  }, [])
  const updateRun = useCallback(
    (r: Run) => watch((prev) => (prev?.id === r.id && prev.revision <= r.revision ? r : prev)),
    [],
  )
  const refresh = useCallback(async () => {
    const seq = ++serial.current
    try {
      const fresh = await orca.plugin.request('library')
      if (seq !== serial.current) return
      update(fresh)
      if (active && fresh.runs.some((s) => s.id === active))
        updateRun(await orca.plugin.request('run', { id: active }))
    } catch (e) {
      fail(message(e))
    }
  }, [active, updateRun])
  const running = data?.runs.some((r) => !finished(r.status))
  // Only the sidebar consumes deliveries. An editor, a confirmation dialog or
  // another task being filled out must never lose its unsaved state.
  useEffect(() => {
    if (!document.body.hasAttribute('data-panel') || incoming || launch?.draft || demo) return
    let pending = false
    const receive = async () => {
      if (pending) return
      pending = true
      try {
        const draft = await orca.plugin.request('receiveDraft')
        if (draft) queue(draft)
      } catch (e) {
        fail(message(e))
      } finally {
        pending = false
      }
    }
    void receive()
    const timer = setInterval(() => void receive(), 2500)
    window.addEventListener('focus', receive)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', receive)
    }
  }, [incoming, launch?.draft, demo])
  useEffect(() => {
    if (!incoming || !data || editing || launch || demo || transfer) return
    let modal: HTMLDialogElement | null
    const deliver = () => {
      // React may detach a dialog before its close event fires. Listen on
      // the dialog itself so a pending delivery still resumes in that case.
      modal = document.querySelector<HTMLDialogElement>('dialog[open]')
      if (modal) {
        modal.addEventListener('close', deliver, { once: true })
        return
      }
      const preferred = incoming.flowId ?? (incoming.source === 'tapd' ? 'tapd' : '')
      request({ flowId: preferred, draft: incoming })
      queue(undefined)
    }
    deliver()
    return () => modal?.removeEventListener('close', deliver)
  }, [incoming, data, editing, launch, demo, transfer])
  useEffect(() => {
    void refresh()
    const sub = orca.plugin.on('changed', () => void refresh())
    const timer = running ? setInterval(() => void refresh(), 8000) : undefined
    return () => {
      clearInterval(timer)
      sub.dispose()
    }
  }, [refresh, running])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === 'enter' &&
        !editing &&
        !demo &&
        !transfer &&
        !active &&
        !launch &&
        !document.querySelector('dialog[open]') &&
        data?.flows.length
      ) {
        e.preventDefault()
        request({ flowId: '' })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editing, active, data, launch, demo, transfer])
  async function copy(f: Workflow) {
    try {
      const clone = await orca.plugin.request('save', {
        ...f,
        id: uid(),
        name: f.name.slice(0, 59) + ' 副本',
        version: 0,
      })
      edit(clone)
      void refresh()
    } catch (e) {
      fail(message(e))
    }
  }
  async function remove({ id, version }: Workflow) {
    try {
      await orca.plugin.request('remove', { id, version })
      void refresh()
    } catch (e) {
      fail(message(e))
    }
  }
  async function open(id: string) {
    try {
      watch(await orca.plugin.request('run', { id }))
    } catch (e) {
      fail(message(e))
      void refresh()
    }
  }
  return (
    <>
      {!data ? (
        <div className="empty">
          <Brand />
          {error ? '暂时无法读取插件数据' : '加载工作流…'}
          <button
            onClick={() => {
              fail('')
              void refresh()
            }}
          >
            <RefreshCw />
            重新加载
          </button>
        </div>
      ) : demo ? (
        <Demo close={() => showDemo(false)} />
      ) : run ? (
        <ReactFlowProvider key={run.id}>
          <Monitor
            run={run}
            control={async (input) => updateRun(await orca.plugin.request('control', input))}
            restart={(index) => request({ flowId: run.flow.id, index })}
            back={() => {
              watch(undefined)
              switchTab('runs')
            }}
          />
        </ReactFlowProvider>
      ) : editing ? (
        <ReactFlowProvider key={editing.id}>
          <Editor
            original={editing}
            library={data.flows}
            copy={copy}
            back={() => edit(undefined)}
            saved={(value) => {
              update({
                ...data,
                flows: data.flows.some((f) => f.id === value.id)
                  ? data.flows.map((f) => (f.id === value.id ? value : f))
                  : [...data.flows, value],
              })
              void refresh()
            }}
          />
        </ReactFlowProvider>
      ) : (
        <Home
          data={data}
          edit={edit}
          tab={tab}
          switchTab={switchTab}
          launch={(id) => request({ flowId: id ?? '' })}
          open={open}
          copy={copy}
          remove={remove}
          refresh={refresh}
          transfer={setTransfer}
          demo={() => showDemo(true)}
        />
      )}
      {transfer && data && (
        <Transfer
          request={transfer}
          library={data.flows}
          close={() => setTransfer(undefined)}
          imported={(flow) => {
            setTransfer(undefined)
            edit(flow)
            void refresh()
          }}
        />
      )}
      {launch !== undefined && data && (
        <Launch
          initial={launch.flowId}
          draft={launch.draft}
          flows={launch.index !== undefined && run ? [run.flow] : data.flows}
          checkpoint={run && launch.index !== undefined ? { run, index: launch.index } : undefined}
          runs={data.runs}
          unreadable={data.unreadable}
          close={() => request(undefined)}
          scheduled={() => {
            watch(undefined)
            request(undefined)
            switchTab('triggers')
            void refresh()
          }}
          started={(r) => {
            watch(r)
            request(undefined)
            edit(undefined)
            void refresh()
          }}
        />
      )}
      {incoming && editing && (
        <div className="toast" role="status">
          收到发派「{incoming.title}」。保存并返回模板后将打开新建任务。
        </div>
      )}
      {error && (
        <div role="alert" className="toast">
          {error}
          <button className="icon" title="关闭" onClick={() => fail('')}>
            <X />
          </button>
        </div>
      )}
    </>
  )
}

const root = createRoot(document.getElementById('root')!)
if (window.orca) {
  root.render(<App />)
} else
  root.render(
    <div className="empty">
      <Brand />
      请从 Orca 插件面板或新建标签页打开。
    </div>,
  )
