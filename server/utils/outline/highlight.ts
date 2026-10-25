import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

let highlighter: ReturnType<typeof createHighlighterCore> | undefined

export async function highlightOutlineCode(code: string, language: string) {
  highlighter ??= createHighlighterCore({
    themes: [
      import('shiki/themes/vitesse-dark.mjs'),
      import('shiki/themes/vitesse-light.mjs'),
    ],
    langs: [
      import('shiki/langs/javascript.mjs'),
      import('shiki/langs/typescript.mjs'),
      import('shiki/langs/tsx.mjs'),
      import('shiki/langs/jsx.mjs'),
      import('shiki/langs/vue.mjs'),
      import('shiki/langs/json.mjs'),
      import('shiki/langs/css.mjs'),
      import('shiki/langs/html.mjs'),
      import('shiki/langs/shellscript.mjs'),
      import('shiki/langs/markdown.mjs'),
      import('shiki/langs/yaml.mjs'),
    ],
    engine: createJavaScriptRegexEngine(),
  })
  const shiki = await highlighter
  return shiki.codeToHtml(code.trimEnd(), {
    lang: shiki.getLoadedLanguages().includes(language) ? language : 'text',
    themes: { dark: 'vitesse-dark', default: 'vitesse-light' },
    defaultColor: false,
  })
}
