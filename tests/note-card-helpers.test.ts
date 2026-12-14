/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveNoteBodyClickAction } from '../src/logics/notes'

const baseContext = {
  standalone: false,
  path: '/notes/tg-1001234567890-101',
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  isInteractiveTarget: false,
  hasSelectedText: false,
}

test('resolveNoteBodyClickAction navigates on plain primary click in list mode', () => {
  assert.equal(resolveNoteBodyClickAction(baseContext), 'navigate')
})

test('resolveNoteBodyClickAction opens new tab on middle-click or Cmd/Ctrl click', () => {
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, button: 1 }), 'open-tab')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, metaKey: true }), 'open-tab')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, ctrlKey: true }), 'open-tab')
})

test('resolveNoteBodyClickAction ignores standalone, interactive targets, selections, and other modifiers', () => {
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, standalone: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, path: '' }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, defaultPrevented: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, isInteractiveTarget: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, hasSelectedText: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, shiftKey: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, altKey: true }), 'none')
  assert.equal(resolveNoteBodyClickAction({ ...baseContext, button: 2 }), 'none')
})
