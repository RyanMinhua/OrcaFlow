// Build a separate companion from the user's MIT-licensed TAPD 待办 0.3.3 source.
// Never edit Orca's content-addressed installation, settings or secret store.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

async function installedSource() {
  if (!process.env.APPDATA) throw Error('请在 npm run build:tapd -- 后指定 TAPD 待办 0.3.3 的源码目录')
  const base = join(process.env.APPDATA, 'orca', 'plugins', 'li363920783.tapd-todo')
  const current = (await readFile(join(base, 'current'), 'utf8').catch(() => '')).trim()
  if (!/^[a-f0-9]{64}$/.test(current))
    throw Error('未找到 TAPD 待办 0.3.3。可用 npm run build:tapd -- <源码目录>。')
  return join(base, current)
}
const source = process.argv[2] ? resolve(process.argv[2]) : await installedSource()
const files = [
  'orca-plugin.json',
  'LICENSE',
  'src/worker.ts',
  'src/panel.tsx',
  'src/protocol.ts',
  'src/panel.check.ts',
  'src/panel.test.tsx',
  'src/worker.test.ts',
]
const hash = createHash('sha256')
const original = {}
for (const file of files) {
  const text = (await readFile(join(source, file), 'utf8')).replaceAll('\r\n', '\n')
  original[file] = text
  hash.update(file).update(text)
}
if (hash.digest('hex') !== '3f22e4c37569b620320293a4360607b79e212ebe68582e08a28644c8b0b177d3')
  throw Error('只适配已核对的 TAPD 待办 0.3.3。当前源码不同，请重新核对接入点。')

const out = 'dist-tapd'
await mkdir(join(out, 'src'), { recursive: true })
const write = (file, text) => writeFile(join(out, file), text, 'utf8')
const manifest = JSON.parse(original['orca-plugin.json'])
Object.assign(manifest, {
  id: 'tapd-todo-flow',
  name: 'TAPD 待办 · Flow',
  version: '0.3.3-flow.1',
  description: '基于 Morin Li 的 TAPD 待办 0.3.3，保留原派单功能，并支持发派到 Orca Flow。',
  engines: { orca: '>=1.4.318' },
  main: 'src/worker.mjs',
})
manifest.contributes.panels[0].title = manifest.name
delete manifest.repository
await write('orca-plugin.json', JSON.stringify(manifest, null, 2) + '\n')
for (const file of ['LICENSE', 'src/panel.check.ts', 'src/panel.test.tsx'])
  await write(file, original[file])

const panel = original['src/panel.tsx']
  .replace('disabled={sending || done', 'disabled={flowBusy() || sending || done')
  .replace(
    "          {dispatchState.phase === 'done' ? (",
    '          <FlowDispatch item={current.item} detail={result} busy={sending || state.phase === "loading"}\n' +
      '            selected={selected} options={options} />\n\n$&',
  )
await write('src/panel.tsx', "import { FlowDispatch,flowBusy } from './FlowDispatch'\n" + panel)
await write(
  'src/protocol.ts',
  original['src/protocol.ts'] +
    '\n' +
    "declare module 'orca' { interface PluginRequests { 'tapd.flow': {\n" +
    "input:{source:'tapd';kind:TapdKind;id:string;title:string;link:string;status?:string;priority?:string;description:string;workspace?:string};\n" +
    'output:{queued:boolean;id:string} } } }\n',
)
for (const file of ['FlowDispatch.tsx', 'flow.test.ts'])
  await copyFile(join('integrations/tapd', file), join(out, 'src', file))

const worker = original['src/worker.ts'].replace(
  "  orca.panels.handle('tapd.dispatch',",
  "  orca.panels.handle('tapd.flow', (input) => sendDraft(input))\n$&",
)
await build({
  stdin: {
    contents: "import { sendDraft } from './src/worker/dispatch'\n" + worker,
    loader: 'ts',
    resolveDir: resolve('.'),
    sourcefile: 'tapd-worker.ts',
  },
  outfile: join(out, 'src/worker.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'eof',
})
await write(
  'src/worker.test.ts',
  original['src/worker.test.ts'].replace("from './worker'", "from './worker.mjs'"),
)
console.log('已生成 TAPD 待办 · Flow 配套插件，目录为 ' + resolve(out))
