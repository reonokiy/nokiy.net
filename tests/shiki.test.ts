/* eslint test/no-import-node-test: off -- Verify the migrated highlighter with Node's built-in runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeToKeyedTokens, createMagicMoveMachine } from '@shikijs/magic-move/core'
import { ShikiMagicMove } from '@shikijs/magic-move/vue'
import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { code1, code2 } from '../src/components/shiki/ShikiMagicMoveDemoCode'

test('Magic Move preserves matching tokens and renders the demo with Shiki 4', async () => {
  const highlighter = await createHighlighterCore({
    themes: [import('shiki/themes/vitesse-light.mjs')],
    langs: [import('shiki/langs/vue.mjs')],
    engine: createJavaScriptRegexEngine(),
  })

  try {
    const options = { lang: 'vue', theme: 'vitesse-light' }
    const machine = createMagicMoveMachine(code => codeToKeyedTokens(highlighter, code, options))
    const before = machine.commit(code1).current
    const after = machine.commit(code2).current
    assert.equal(before.tokens.map(token => token.content).join(''), `${code1}\n`)
    assert.equal(after.tokens.map(token => token.content).join(''), `${code2}\n`)
    const previousKeys = new Set(before.tokens.map(token => token.key))
    assert(after.tokens.some(token => previousKeys.has(token.key) && token.content.includes('greeting')))

    const html = await renderToString(createSSRApp({
      render: () => h(ShikiMagicMove, { highlighter, code: code2, ...options }),
    }))
    assert.match(html, /shiki-magic-move-container/)
    assert.match(html, /shiki-magic-move-item/)
    assert.match(html, /greeting/)
  }
  finally {
    highlighter.dispose()
  }
})
