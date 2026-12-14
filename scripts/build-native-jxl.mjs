import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const crateDir = join(rootDir, 'native', 'jxl-encoder')
const manifestPath = join(crateDir, 'Cargo.toml')
const outPath = join(crateDir, 'nokiy-jxl-encoder.node')

function libFilenameForPlatform() {
  if (process.platform === 'darwin')
    return 'libnokiy_jxl_encoder.dylib'
  if (process.platform === 'win32')
    return 'nokiy_jxl_encoder.dll'
  return 'libnokiy_jxl_encoder.so'
}

function runCargoBuild() {
  const cargoArgs = ['build', '--release', '--manifest-path', manifestPath]
  const cargoEnv = process.env.CARGO

  if (cargoEnv)
    return spawnSync(cargoEnv, cargoArgs, { stdio: 'inherit', cwd: rootDir })

  const direct = spawnSync('cargo', cargoArgs, { stdio: 'inherit', cwd: rootDir })
  if (direct.status === 0)
    return direct

  // Fall back to mise-managed Rust toolchain when cargo is not active in global PATH.
  return spawnSync('mise', ['exec', 'rust@1.97.1', '--', 'cargo', ...cargoArgs], {
    stdio: 'inherit',
    cwd: rootDir,
  })
}

const result = runCargoBuild()
if (result.error)
  throw result.error
if (result.status !== 0)
  process.exit(result.status ?? 1)

const builtPath = join(crateDir, 'target', 'release', libFilenameForPlatform())
if (!existsSync(builtPath))
  throw new Error(`Expected built native addon at ${builtPath}`)

mkdirSync(dirname(outPath), { recursive: true })
copyFileSync(builtPath, outPath)
console.log(`Built native JXL addon: ${outPath}`)
