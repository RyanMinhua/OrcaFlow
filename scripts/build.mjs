import { build } from 'esbuild'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'

// Release builds must not hot-reload a running development plugin in dist/.
const release = process.argv.includes('--bundle')
const out = release ? 'bundle' : 'dist'
await mkdir(out, { recursive: true })
const manifest = JSON.parse(await readFile('orca-plugin.json', 'utf8'))
if (manifest.version !== JSON.parse(await readFile('package.json', 'utf8')).version)
  throw Error('插件与 package.json 的版本不一致')
if (!release) {
  manifest.main = basename(manifest.main)
  for (const frame of [...manifest.contributes.panels, ...manifest.contributes.customEditors]) {
    frame.entry = basename(frame.entry)
  }
  await writeFile('dist/orca-plugin.json', JSON.stringify(manifest, null, 2) + '\n')
  await copyFile('tests/plugin.test.ts', 'dist/plugin.test.ts')
  await copyFile('LICENSE', 'dist/LICENSE')
  await mkdir('dist/docs', { recursive: true })
  await copyFile('docs/demo.png', 'dist/docs/demo.png')
}
const html = await readFile('src/index.html', 'utf8')
await writeFile(out + '/panel.html', html.replace('<body>', '<body data-panel>'))
await copyFile('src/index.html', out + '/index.html')
const outputs = await Promise.all([
  build({
    entryPoints: ['src/worker/index.ts'],
    outfile: out + '/worker.mjs',
    metafile: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    legalComments: 'eof',
  }),
  build({
    entryPoints: ['src/ui/index.tsx'],
    outfile: out + '/app.js',
    // A clean checkout may not have generated Orca's base tsconfig yet.
    jsx: 'automatic',
    metafile: true,
    bundle: true,
    minify: true,
    target: 'chrome122',
    format: 'iife',
    legalComments: 'eof',
  }),
])

const packages = new Set()
for (const { metafile } of outputs) {
  for (const path of Object.keys(metafile.inputs)) {
    const dir = path.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
    if (dir) packages.add(dir)
  }
}
const notices = []
for (const dir of [...packages].sort()) {
  const { name, version } = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
  const file = (await readdir(dir)).find((f) => /^LICENSE(\.(md|txt))?$/i.test(f))
  if (!file) throw Error('缺少第三方许可文件 ' + name)
  const license = await readFile(dir + '/' + file, 'utf8')
  notices.push(name + ' ' + version + '\n\n' + license.trim().replaceAll('\r\n', '\n'))
}
await writeFile(out + '/THIRD_PARTY_NOTICES.txt', notices.join('\n\n--------\n\n') + '\n')
