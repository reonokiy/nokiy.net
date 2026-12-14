**[nokiy.net](https://nokiy.net)** — inspired by <antfu.me>.

## Architecture

Nuxt 4 (`node-server` Nitro preset on Node 24) owns routing, full-site SSR, head metadata, API endpoints, and browser hydration on Talos Kubernetes (behind Cloudflare proxy).

The codebase is organized in four layers:

- **`shared/schemas/` & `shared/contracts/`**: Versioned Zod v4 ATProto PDS record schemas (`schemaVersion: 2` for `net.nokiy.post`, `net.nokiy.photo`, `net.nokiy.note`, `net.nokiy.comment`), Web DTOs, timeline contracts, and `isValidTargetKey`.
- **`server/infra/`**: Split PostgreSQL 18 repositories (`posts.repo.ts`, `photos.repo.ts`, `notes.repo.ts`, `link-previews.repo.ts`, `comments.repo.ts`) + in-memory dev repo, ATProto PDS HTTP client with Zod write validation & Bluesky AppView helpers, Pocket ID OIDC PKCE admin authentication (`oidc.ts`), stateless server-side Bluesky OAuth, ALTCHA v2 security helpers, Markdown/Mermaid/Shiki/rich-link/OG link-preview cache renderers, and mixed timeline aggregator.
- **`server/ingest/`**: External source connectors that ingest exclusively into our ATProto PDS (`pds.nokiy.net`):
  - **Outline (`server/ingest/outline/`)**: Signed webhooks (`/api/integrations/outline/webhook`) & periodic sync into `net.nokiy.post` (`outline-<uuid>`).
  - **Telegram Channel (`server/ingest/telegram/`)**: Bot API webhooks (`/api/integrations/telegram/webhook`, verifying `X-Telegram-Bot-Api-Secret-Token`) into `net.nokiy.note` (`tg-<channelId>-<messageId>`), including UTF-16 entity -> Markdown conversion, Sharp WebP + BlurHash media archival into PDS blobs, edit updates, and multi-photo album debouncing via Restate; plus offline Telegram Desktop JSON export CLI (`pnpm notes:import-telegram`).
- **`server/projections/` & `server/workflows/`**: Restate 1.8.1 Durable Workflows (`PdsRepoSync`, `PhotoAdmin`, `OutlineToPdsSync`, `TelegramIngest`, `TelegramAlbumBuffer`, `ThreadCommentSync`, `AnonymousComment`) plus internal media upload server (`:9081`) that keep PDS authoritative while projecting state into rebuildable PostgreSQL 18 read tables (`nokiy_net_app` remains strictly `SELECT`-only on `nokiy-net-web`).

## Frontend Views

See [`docs/design-system.md`](./docs/design-system.md) for the UI design specification (strictly flat, borderless planar design language; any UI change must follow and dynamically maintain that document) and [`docs/testing-guidelines.md`](./docs/testing-guidelines.md) for mandatory multi-network, light/dark, and click-flow video testing rules.

- **`/` (Mixed Timeline)**: Chronological stream merging articles (`post`), daily notes (`note`), and photography (`photo`), with instant `all / posts / notes / photos` filtering.
- **`/notes` & `/notes/[rkey]`**: Dedicated notes stream with `#tag` filtering, lightbox/video/audio media gallery, clickable spoilers, RSS (`/notes/feed.xml`), and unified anonymous/Bluesky comments.
- **`/posts` & `/photos`**: Dedicated blog writing & photography gallery views (100% public, zero admin controls or auth checks so public pages stay CDN-cacheable).
- **`/admin`, `/admin/photos`, `/admin/photos/upload`, `/admin/photos/[rkey]`**: Dedicated operator console served with `Cache-Control: private, no-store` and `X-Robots-Tag: noindex, nofollow` (and backed by `/api/admin/**` + `/api/photos/manage`) for multi-photo upload, EXIF/metadata editing, and deletion.

## Development and local verification

### Fast local dev (in-memory seed, no Docker needed)

```sh
pnpm install --frozen-lockfile
pnpm dev                 # Nuxt dev server (seeds from seed/posts & photos/)
pnpm typecheck
pnpm test                # Unit tests (Markdown, Pele Mermaid, Outline->PDS, Telegram/Notes, PDS sync, Bsky OAuth, ALTCHA, Shiki)
pnpm build               # Builds .output/ (Nitro node-server) + dist/server/{restate,migrate}.mjs
```

### Full local Docker Compose stack (PG18 + real PDS + mock PLC + mock Outline + mock Telegram + Dex OIDC + Restate 1.8.1 + read-only web)

```sh
docker compose up -d --build --wait
pnpm test:e2e:compose                              # Full E2E: PDS migration, Outline & Telegram webhooks, Dex OIDC PKCE admin photo upload/edit/delete, Restate, PG18, ALTCHA, Bluesky comments, blobs, feeds
SSR_TEST_URL=http://127.0.0.1:3000 pnpm test       # Full unit + live SSR + Markdown negotiation + Matrix CORS integration tests
```

Local Dex (`http://127.0.0.1:5556/dex`) password-DB accounts for Compose development:

- Allowed admin user: `nokiy@nokiy.net` / `password`
- Unauthorized test user (rejected fail-closed with 403): `guest@nokiy.net` / `password`

## Content CLI (PDS publishing & migration)

```sh
pnpm posts:migrate                        # Upsert Markdown articles in seed/posts/ into PDS and trigger Restate sync
pnpm posts:publish <md>                   # Publish a single Markdown article to PDS
pnpm photos:migrate                       # Idempotently migrate photos/*.jpg + sidecars (EXIF + display WebP + original) to PDS
pnpm photos:publish <img> --caption "..." --tags street,tokyo
pnpm notes:import-telegram <export-dir>   # Idempotently import Telegram Desktop JSON export (result.json + media) into PDS
pnpm pds:migrate-v2 [--dry-run]           # Idempotently upgrade legacy v1 PDS records in-place to structured Zod v2 schemas
```

## Production deployment (Talos Kubernetes)

CI (`.github/workflows/publish-image.yaml`) builds and pushes the Node 24 container image (`ghcr.io/reonokiy/nokiy.net`). Kubernetes manifests, CNPG PostgreSQL 18 cluster, OpenBao `ExternalSecret`s, Restate registration Job, and `NetworkPolicy` definitions live in the companion `talos` repository under `clusters/production/apps/nokiy-net/`.

To enable Pocket ID (`https://id.nokiy.net`) OIDC admin sign-in and Web photo upload/edit/delete in production:

1. Register a Pocket ID OIDC client with callback URL `https://nokiy.net/api/auth/oidc/callback` (PKCE enabled).
2. Create Kubernetes Secret `nokiy-net-oidc` in namespace `nokiy-net` with keys:
   - `OIDC_CLIENT_ID`
   - `OIDC_CLIENT_SECRET`
3. `nokiy-net-web` reads `OIDC_ISSUER` (`https://id.nokiy.net`), `OIDC_ALLOWED_SUBJECTS`, and `SYNC_INTERNAL_URL` (`http://nokiy-net-sync-internal.nokiy-net.svc.cluster.local:9081`), forwarding photo uploads to `nokiy-net-sync` (`INTERNAL_ADMIN_PORT=9081`) authenticated with `SYNC_API_TOKEN`.

## Markdown responses

The public agent guide is served at [`/AGENTS.md`](https://nokiy.net/AGENTS.md) with `Content-Type: text/markdown; charset=utf-8`.

```sh
curl -H 'Accept: text/markdown' https://nokiy.net/posts/home-network
curl -H 'Accept: text/markdown' https://nokiy.net/notes
```

HTML is the default. Negotiated pages return `Vary: Accept` and `Cache-Control: no-store`, starting with YAML frontmatter containing `title`, canonical `url`, and `links` (`navigation` and `up`).

Code is [MIT](./LICENSE); words and images are
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
