import { zipSync, unzipSync } from 'fflate'
import { mkdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const manifest = JSON.parse(await readFile('orca-plugin.json', 'utf8'))
const name = 'OrcaFlow-' + manifest.version
const files = [
  'orca-plugin.json',
  'LICENSE',
  'README.md',
  'README.en.md',
  'docs/demo.png',
  'docs/guide.md',
  'docs/guide.en.md',
  'bundle/app.js',
  'bundle/app.css',
  'bundle/panel.html',
  'bundle/index.html',
  'bundle/worker.mjs',
  'bundle/THIRD_PARTY_NOTICES.txt',
  'examples/bug-fix.orcaflow',
  'examples/code-review.orcaflow',
  'examples/feature-development.orcaflow',
  'examples/test-driven-development.orcaflow',
  'examples/unity-development.orcaflow',
]
const entries = {}
for (const file of files) entries[file] = await readFile(file)
const zip = zipSync(entries, { level: 9, mtime: new Date(2020, 0, 1) })

// Check precisely what someone unpacking this archive would get.
const stage = await mkdtemp(join(tmpdir(), 'OrcaFlow-package-'))
try {
  for (const [path, data] of Object.entries(unzipSync(zip))) {
    const target = join(stage, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
  }
  for (const command of ['validate', 'check']) {
    const output = execFileSync(
      process.execPath,
      ['scripts/orca.mjs', 'plugin', command, stage, '--json'],
      { encoding: 'utf8', windowsHide: true },
    )
    if (!JSON.parse(output).ok) throw Error(output)
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
await mkdir('release', { recursive: true })
await writeFile('release/' + name + '.zip', zip)
const hash = createHash('sha256').update(zip).digest('hex')
await writeFile('release/' + name + '.zip.sha256', hash + '  ' + name + '.zip\n')
console.log('已通过 Orca 校验 · release/' + name + '.zip · SHA-256 ' + hash)
