**[nokiy.net](https://nokiy.net)** — inspired by <antfu.me>.

## Architecture

Nuxt 4 owns routing, full-site SSR, head metadata and browser hydration. Nitro
runs on Cloudflare Workers; Nuxt Content 3 queries a D1 content index. Markdown
in `content/` remains the source of truth. Existing Vue components, UnoCSS styles,
URLs, photos and watch data are retained. There is no SPA fallback or page SSG.

Node 24 and pnpm 10.26.1 are used for builds. Node native SQLite is used only for
local content processing; Workers use the `DB` D1 binding. Mermaid SVGs, photo
metadata and share images are generated in Node during the build. Native image
libraries and DOM emulation never run inside a Worker request.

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

1. Authenticate Wrangler interactively with an account authorized to manage this
   Worker and D1. Never commit credentials or put them in build logs.
2. Create `nokiy-net-content` with `wrangler d1 create nokiy-net-content`.
3. Set `NUXT_CONTENT_D1_ID` to that database's ID in the deployment environment
   (including Cloudflare Workers Builds). This is a public resource identifier,
   not an API credential.
4. Run `pnpm run deploy`. This validates the ID, builds and deploys Nitro's generated
   `.output/server/wrangler.json`. Keep the Worker name `nokiy-net` and its
   existing custom domain. If using Workers Builds, set its deploy command to
   `pnpm run deploy` and avoid a redundant separate build command.
5. Verify HTML, Markdown, assets, feeds, Matrix discovery and browser hydration
   against the real domain before declaring the rollout complete.

A build without `NUXT_CONTENT_D1_ID` uses an explicit local-only dummy ID so
Wrangler preview can emulate D1 without cloud credentials. `pnpm run deploy` rejects
that ID. CI builds also require the real ID unless
`NUXT_CONTENT_LOCAL_PREVIEW=1` explicitly selects a test build. Do not deploy a
preview artifact by calling Wrangler directly. Nuxt Content manages its content
index from the build's SQL dump; no hand-written schema migration is needed.
D1 contains derived article content, not accounts or application secrets.

RSS and sitemap files are generated into `public/` before Nuxt builds and are
ignored by Git. Matrix discovery headers are owned by Nuxt `routeRules` and
exported by Nitro to Workers assets headers; do not add overlapping `_headers`
rules, which would duplicate `Access-Control-Allow-Origin` and break CORS.

## Markdown responses

```sh
curl -H 'Accept: text/markdown' https://nokiy.net/posts/home-network
```

HTML is the default. A small Nitro response hook implements standard `Accept`
quality values, `Vary: Accept`, 406/405 and HEAD behavior. Negotiated pages use
`Cache-Control: no-store` to prevent shared caches from mixing representations;
fingerprinted assets retain immutable caching. Markdown comes from the rendered
page, including post lists, photos and watch items, with navigation removed.
Code fences, tables, math and Mermaid source are preserved. Unknown pages return
404 in either format. JSON discovery documents and feeds bypass negotiation.

Code is [MIT](./LICENSE); words and images are
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
