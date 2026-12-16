/* eslint-disable test/no-import-node-test -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { transformWgsl } from '@vgpu/wgsl/loader-vite'
import { resolveShader } from '@vgpu/wgsl/runtime'
import {
  acquireDarkOverlay,
  hasActiveDarkOverlay,
  onDarkOverlayChange,
} from '../src/logics/overlay-state'

const ART_DOTS_WGSL_PATH = resolve(process.cwd(), 'src/components/art-dots.wgsl')

test('art-dots.wgsl resolves @vgpu/wgsl-std imports cleanly with zero diagnostics', async () => {
  const resolved = await resolveShader({
    entry: ART_DOTS_WGSL_PATH,
    validate: 'off',
    minify: true,
  })

  assert.deepEqual(resolved.diagnostics, [])
  assert.match(resolved.wgsl, /\bfn\s+vs_main\b/)
  assert.match(resolved.wgsl, /\bfn\s+fs_main\b/)
  assert.match(resolved.wgsl, /@builtin\(instance_index\)/)
  assert.match(resolved.wgsl, /@group\(0\)\s*@binding\(0\)\s*var<uniform>/)
  assert.ok(resolved.wgsl.length > 500, 'resolved WGSL should inline simplex3d/hash2 helpers')

  const source = await readFile(ART_DOTS_WGSL_PATH, 'utf8')
  const viteModule = await transformWgsl(source, ART_DOTS_WGSL_PATH, { minify: true })
  assert.match(viteModule.code, /export default/)
  assert.match(viteModule.code, /vs_main/)
  assert.match(viteModule.code, /fs_main/)
})

test('overlay-state tracks overlapping fullscreen dark overlays and is idempotent on release', () => {
  const events: boolean[] = []
  const unsub = onDarkOverlayChange(open => events.push(open))

  assert.equal(hasActiveDarkOverlay(), false)

  const releaseA = acquireDarkOverlay()
  assert.equal(hasActiveDarkOverlay(), true)
  assert.deepEqual(events, [true])

  const releaseB = acquireDarkOverlay()
  assert.equal(hasActiveDarkOverlay(), true)
  assert.deepEqual(events, [true])

  // Releasing A twice does not underflow or drop B's claim.
  releaseA()
  releaseA()
  assert.equal(hasActiveDarkOverlay(), true)
  assert.deepEqual(events, [true])

  releaseB()
  assert.equal(hasActiveDarkOverlay(), false)
  assert.deepEqual(events, [true, false])

  unsub()
})
