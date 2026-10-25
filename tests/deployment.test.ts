/* eslint test/no-import-node-test: off -- Reject unsafe production D1 bindings before publishing. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateDeploymentDatabases } from '../config/deployment'

const content = '924eb4cf-e1b9-4296-a4ff-b661230b4fbd'
const outline = '11111111-1111-4111-8111-111111111111'

test('production requires separate, non-placeholder content and Outline databases', () => {
  assert.doesNotThrow(() => validateDeploymentDatabases(content, outline))
  for (const invalid of ['', 'not-a-uuid', '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001']) {
    assert.throws(() => validateDeploymentDatabases(invalid, outline), /real content D1/)
    assert.throws(() => validateDeploymentDatabases(content, invalid), /separate Outline D1/)
  }
  assert.throws(() => validateDeploymentDatabases(content, content.toUpperCase()), /separate D1 database/)
})
