**[nokiy.net](https://nokiy.net)** — inspired by <antfu.me>.

## Architecture

Nuxt 4 owns routing, full-site SSR, head metadata and browser hydration. Nitro
runs on Cloudflare Workers; Nuxt Content 3 queries a D1 content index. Markdown
in `content/` remains the source of truth for repository pages; the configured
Outline Collection supplies runtime documents. Existing Vue components, UnoCSS styles,
URLs, photos and watch data are retained. There is no SPA fallback or page SSG.

Node 24 and pnpm 12.15.0 are used for builds. Node native SQLite is used only for
local content processing; Workers use the `DB` D1 binding. Mermaid SVGs are rendered
with Pele; photo metadata and share images are also generated in Node during the
build. Native image libraries never run inside a Worker request.

## Development and verification

```sh
pnpm install --frozen-lockfile
pnpm dev                 # Nuxt development server on port 3333
pnpm build               # .output/server Worker and .output/public assets
pnpm preview             # production Worker + local D1 on port 3333
pnpm typecheck
pnpm test                # pure unit tests; HTTP tests require SSR_TEST_URL
SSR_TEST_URL=http://127.0.0.1:3333 pnpm test
pnpm exec playwright install chromium
pnpm test:browser        # against the same running preview
```

The unused legacy `ListDemos.vue` component is excluded from Nuxt scanning and
checking because its referenced `demo/data` directory is absent from this repo.
The rest of the application is checked with Nuxt's generated types.

## Production deployment

The production `nokiy-net-content` D1 database is declared in
`config/deployment.ts` and bound as `DB` by Nitro's generated Wrangler config.
The committed ID is a public resource identifier; no credential is committed.

Authenticate Wrangler interactively with an account authorized to manage this
Worker and D1, configure the separate Outline database and production API key
using `docs/outline-integration.md`, then run `pnpm run deploy`. The command validates both bindings,
builds, prepares the Outline D1 schema and deploys `.output/server/wrangler.json`. Keep the Worker name
`nokiy-net` and its existing custom domain. Workers Builds can continue using
`pnpm run deploy:check && pnpm build` as the build command, followed by
`pnpm run outline:db && pnpm exec wrangler deploy --config .output/server/wrangler.json` as the deployment command.
The production Outline D1 ID is declared alongside the content database in
`config/deployment.ts`; `NUXT_OUTLINE_D1_ID` optionally overrides it for another environment.

`NUXT_CONTENT_D1_ID` optionally overrides the declared database for another
environment. `NUXT_CONTENT_LOCAL_PREVIEW=1` selects a local-only dummy ID for CI;
it also selects a separate local-only Outline D1 ID. `pnpm run deploy` rejects
these IDs and rejects reusing the content database for Outline. `pnpm run deploy:check`
loads `.env` and validates production database IDs without publishing anything.
Wrangler preview always emulates D1 locally.
Do not deploy a CI preview artifact by calling Wrangler directly. Nuxt Content
manages its derived content index from the build's SQL dump; D1 contains article
content, not accounts or application secrets.

After deployment, verify HTML, Markdown, assets, feeds, Matrix discovery and
browser hydration against the real domain before declaring the rollout complete.

Repository feed content is bundled during builds. Blog RSS, Atom, JSON feeds
and the sitemap combine both sources at request time.
Matrix discovery headers are owned by Nuxt `routeRules` and
exported by Nitro to Workers assets headers; do not add overlapping `_headers`
rules, which would duplicate `Access-Control-Allow-Origin` and break CORS.

## Markdown responses

The public agent guide is served at [`/AGENTS.md`](https://nokiy.net/AGENTS.md)
from `public/AGENTS.md`, with `Content-Type: text/markdown; charset=utf-8`.
It describes content discovery and Markdown requests for website visitors.

```sh
curl -H 'Accept: text/markdown' https://nokiy.net/posts/home-network
```

HTML is the default. A small Nitro response hook implements standard `Accept`
quality values, `Vary: Accept`, 406/405 and HEAD behavior. Negotiated pages use
`Cache-Control: no-store` to prevent shared caches from mixing representations;
fingerprinted assets retain immutable caching. Markdown is served directly from
repository and Outline source, independently of the Vue/HTML renderer. Post lists
and galleries have dedicated Markdown renderers using the same content catalogs
as the website. Dates, reading times and interface labels are not inserted into
the body. Code fences, tables, math and Mermaid source are preserved. Unknown pages return
404 in either format. JSON discovery documents and feeds bypass negotiation.
Markdown responses start with YAML frontmatter containing `title`, the canonical
page `url`, and `links` with `rel`, `label`, and a site-relative `url`. These links
preserve internal header navigation (`navigation`) and the parent-page link
(`up`) from shared navigation data. Body links remain in place; Outline document
and attachment destinations are rewritten using the same rules as HTML.

## Outline documents

`/posts` combines repository articles with a configured Outline Collection in
one Blog timeline. Outline articles use `/posts/<UUID>`.
Outline uses a server-side API key from a dedicated read-only account, a 24-hour
content cache, and signed webhook invalidation; content edits require no rebuild.
Repository articles keep their existing build and publishing flow. See the
[integration guide](docs/outline-integration.md) and `.env.example` for local
configuration, the separate production D1 binding, and supported content formats.

Code is [MIT](./LICENSE); words and images are
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
