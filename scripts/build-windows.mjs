import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../desktop/windows/', import.meta.url))
const cache = path.join(project, '.cache', 'builder')
mkdirSync(cache, { recursive: true })
const env = { ...process.env, ELECTRON_BUILDER_CACHE: cache }
execFileSync(process.execPath, [path.join(project, 'node_modules/electron-builder/out/cli/cli.js'),
  '--projectDir', '.stage', '--config', 'electron-builder.yml', '--win', 'nsis', '--x64'],
{ cwd: project, env, stdio: 'inherit' })
