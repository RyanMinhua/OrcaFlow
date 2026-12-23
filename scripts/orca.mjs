import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const bundled = join(process.env.LOCALAPPDATA || '', 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
const command =
  process.env.ORCA_CLI_COMMAND ||
  (process.platform === 'win32' && existsSync(bundled)
    ? bundled
    : process.platform === 'linux'
      ? 'orca-ide'
      : 'orca')
const result = spawnSync(command, process.argv.slice(2), { stdio: 'inherit', windowsHide: true })
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
