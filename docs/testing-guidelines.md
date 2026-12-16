# nokiy.net UI & Browser Testing Specification

This document defines the mandatory browser verification standards for **nokiy.net**.

> **Mandatory Compliance & Dynamic Maintenance**
>
> - **After EVERY UI modification** (`src/components/**`, `src/pages/**`, `src/styles/**`, `src/app.vue`, `src/plugins/view-transitions.client.ts`, `src/logics/view-transition.ts`, `unocss.config.ts`), you MUST run browser verification covering **screenshots**, **interactive click-flow screen recordings**, **multiple network profiles**, and **both light and dark themes**.
> - **Zero tolerance** for jank (`卡顿`), flicker / blank-frame flashes (`闪烁`), double-exposure ghosting, or unexpected layout shifts (`布局偏移` / CLS).
> - Keep this document dynamically updated whenever adding new interactive surfaces, transitions, or verification harnesses.

---

## 1. Visual & Motion Quality Gates

Every UI change must satisfy all of the following gates before being considered complete:

| Gate                           | Target / Threshold                                                                                  | What to Verify                                                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Zero Flicker / Flash**       | 0 blank/black frames during route, tab, thread, lightbox, or theme transitions                      | Simultaneous cross-fade; no sequential fade-out gap; no same-thread full-page transition flash.                                                                                             |
| **Zero Ghosting / Snapping**   | 0 mismatched shared-element text/layout morphs; 0 `SubNav`/`AdminNav` vertical/horizontal teleports | `vt-photo` / `vt-viewer-photo` only morph identical photos; viewport-bounded `root` preserves scroll position; pinned chrome stays stationary; scroll restores before new snapshot capture. |
| **Zero Layout Shift (CLS)**    | `CLS <= 0.01` (target `0.000`) per route & interaction                                              | Images reserve exact aspect-ratio boxes; 0-comment pages emit 0 skeleton rows; threads avoid jumps.                                                                                         |
| **Zero Jank / Stutter**        | Smooth, responsive transitions; no hydration warnings or console errors                             | No main-thread stalls, no redundant config/comment/tab refetches, zero console/page errors.                                                                                                 |
| **Caching, PWA & Security**    | Immutable static assets, weak `ETag`/304, safe SW policy, dynamic `theme-color`, zero cache leakage | Fonts `max-age=31536000, immutable`; public JSON/HTML emit weak `ETag` + 304; `/admin*`, `/oauth*`, `/api/auth/*`, `/api/comments*` stay `private, no-store` and bypassed by `/sw.js`.      |
| **Design Language Compliance** | Strictly flat, borderless planar aesthetic ([`docs/design-system.md`](./design-system.md))          | 0 floating boxes, 0 shadows, 0 `backdrop-blur`, 0 stacked horizontal/vertical divider lines.                                                                                                |

---

## 2. Mandatory Browser Verification Matrix

After any UI edit, verify the **built production bundle** (`pnpm build` + `node .output/server/index.mjs`) in a real Chromium browser across this full matrix:

### 2.1 Theme Coverage (`明暗主题`)

Test every affected page and interactive flow in **both**:

1. **Dark mode** (`#050505` canvas + `ArtDots`)
2. **Light mode** (`#fff` canvas + `ArtDots`)
3. **Live theme switch** (`Toggle Color Scheme` button) mid-session without flicker or broken contrast.

### 2.2 Network Environment Coverage (`不同网络环境`)

Test under at least **two** distinct network profiles:

1. **Fast / Local network** (normal latency & bandwidth): verifies instant cache hits, hover prefetch, View Transition timing, and zero double-paint flickers.
2. **Throttled / Slow network** (CDP `Network.emulateNetworkConditions`, e.g., Slow 3G/4G: `latency: 250–400ms`, `downloadThroughput: 500–750 KB/s`, plus delayed API/image responses): verifies:
   - Exact aspect-ratio placeholder reservation while images stream in (0.000 CLS)
   - Smooth BlurHash → cached `800px` preview → `1200px` hero → `2400px` / lossless JXL `PhotoViewer` progressive upgrade without blurry downgrade flash or brightness dip
   - No late-inserting ancestor slam or 0-comment skeleton collapse jump
   - Stable loading skeletons matching final geometry (and zero skeletons when switching prewarmed core tabs)

### 2.4 HTTP Caching, Service Worker, PWA & Client Prewarm Verification

Whenever touching caching, Service Worker, PWA metadata, client prefetching, or photo loading (`server/infra/html-cache.ts`, `server/infra/api-cache.ts`, `public/sw.js`, `public/manifest.webmanifest`, `src/plugins/pwa.client.ts`, `src/logics/cache.ts`, `src/components/photos/*`, `src/pages/photos/*`), verify all of the following against the built production server:

1. **HTTP Cache & Conditional `304` Headers** (`tests/http-cache.test.ts` + `tests/browser/ui-motion.spec.ts`):
   - `/assets/fonts/**` returns `Cache-Control: public, max-age=31536000, immutable`.
   - `/sw.js` returns `Cache-Control: no-cache, no-store, must-revalidate` and `Service-Worker-Allowed: /`.
   - `/manifest.webmanifest` returns `application/manifest+json` + `Cache-Control: public, max-age=3600`.
   - Public read-only JSON GET routes (`/api/timeline`, `/api/posts`, `/api/posts/[...slug]`, `/api/notes`, `/api/notes/[rkey]`, `/api/photos`, `/api/photos/[rkey]`, `/api/config`) and public HTML pages emit deterministic weak `ETag` (`W/"..."`) and return HTTP `304` with 0-byte body on matching `If-None-Match`.
   - Unrelated cookies keep public HTML cacheable and bfcache-safe (`public, max-age=0, must-revalidate`), while auth cookies (`nokiy_admin_session`, `nokiy_oidc_tx`, `nokiy_bsky_session`, `nokiy_bsky_tx`), `Authorization`, `Set-Cookie`, `/admin*`, and `/oauth*` strictly return `private, no-store` with no `ETag`.
2. **Service Worker Cache Policy & Admin Bypass** (`tests/sw-cache-policy.test.ts` + `serviceWorkers: 'allow'` browser test):
   - `/sw.js` registers cleanly in production (`!import.meta.dev`), caches static assets (`nokiy-static-v1`), media blobs (`nokiy-media-v1`, bounded 150-entry LRU), public JSON APIs (`nokiy-api-v1` SWR), and public HTML navigations (`nokiy-pages-v1` Network-First).
   - Sensitive routes (`/admin*`, `/oauth*`, `/api/auth/*`, `/api/admin/*`, `/api/comments*`, `/api/altcha/*`, `/api/sync/*`, `/api/integrations/*`, `/api/health/*`, `/api/photos/manage`), non-GET methods, cross-origin URLs, and `Range` requests are strictly bypassed and never enter Cache Storage.
   - Dispatching `nokiy:sw-invalidate` (`INVALIDATE_PREFIXES`) evicts matching `/api/photos` and `/api/timeline` entries.
   - Note: `playwright.config.ts` defaults to `serviceWorkers: 'block'` so mocked `page.route()` tests stay deterministic; live SW browser tests explicitly opt into `serviceWorkers: 'allow'`.
3. **PWA Manifest & Dynamic `theme-color`**:
   - Confirm `viewport-fit=cover`, `<link rel="manifest" href="/manifest.webmanifest">`, valid icon dimensions in `public/manifest.webmanifest`, and first-in-head `<meta name="theme-color" data-dynamic-theme-color>` updating live across dark/light toggles and fullscreen dark lightbox (`[role="dialog"][aria-modal="true"]`) open/close.
4. **4-Tab Idle Prewarm, Hydration-Safe Snapshots & Progressive Photos** (`tests/client-cache.test.ts` + `tests/browser/ui-motion.spec.ts`):
   - Verify idle prewarm populates missing core tabs (`timeline:all`, `posts-list:blog`, `notes:all`, `photos-gallery`) in both `payload.data` and `localStorage` without reading `localStorage` during SSR or initial hydration (`isHydrating`), yielding zero hydration errors and zero list API refetches / loading skeletons when switching all 4 tabs.
   - Verify `/photos` → `/photos/[rkey]` → `PhotoViewer` renders the progressive 3-layer stack (`w=800` lossy preview → `w=1200` lossy hero → `w=2400` / lossless JXL full viewer) with `CLS <= 0.01`.

### 2.3 Multi-Location Click-Flow Recording (`不同位置点击录屏`)

Screenshots alone are **never sufficient** for UI changes. You MUST also record interactive browser videos clicking across multiple UI locations and inspect the recordings frame-by-frame to catch transient flashes or jank:

1. **Top-level section tabs**: `/` (`All`) → `/posts` → `/notes` → `/photos` → `/` (verify `SubNav` stays rock-solid with zero vertical shift).
2. **Timeline / List → Note detail → Back → Repeat click**: click different notes (including a note with a tall image ancestor and link card), go back, and click again (verify zero blank flash, zero `SubNav` collision, zero ancestor jump).
3. **In-thread note-to-note switching**: on `/notes/[rkey]`, click between ancestor and reply notes inside the same thread (verify smooth in-place opacity focus shift with zero full-page transition flash).
4. **Photo gallery → Photo detail → Fullscreen `PhotoViewer` lightbox**: open a photo (including a scrolled below-the-fold photo on mobile `390×844`), scroll to EXIF/Histogram/Comments, open & close the lightbox, and step Previous/Next (including slugged photos).
5. **Article & note lightboxes + query filters**: `/` or `/posts` → `/posts/[slug]` (including prose image lightbox) → back; `/notes` image lightbox open/close and `#hashtag` query filter transition; `/photos` tag/date filter clear transition.
6. **Interactive controls & theme toggle**: switch `Anonymous` / `Bluesky` comment tabs, focus inputs, toggle dark/light theme (including rapid double-tap), and open/close any modified admin/UI popovers.

---

## 3. Running Automated & Recording Checks

### 3.1 Automated Test Suite

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run Playwright browser checks (including layout-shift, multi-network, and light/dark motion assertions in `tests/browser/ui-motion.spec.ts`):

```sh
PORT=3333 HOST=127.0.0.1 node .output/server/index.mjs &
SERVER_PID=$!
trap "kill $SERVER_PID 2>/dev/null || true" EXIT
SSR_TEST_URL=http://127.0.0.1:3333 pnpm run test:browser
```

### 3.2 Capturing Screenshots & Click-Flow Videos

- **Interactive agent preview**: Use `preview_open`, `preview_set_appearance` (`dark` / `light`), `preview_recording_start`, perform real clicks with `preview_act`, call `preview_recording_stop`, and inspect both the saved video and `preview_snapshot(save=true)` screenshots.
- **Playwright video + CDP throttling**: Record video via Playwright `recordVideo` across Fast and Slow 3G/4G CDP profiles in both `light` and `dark` color schemes, measure `PerformanceObserver('layout-shift')` CLS, and visually inspect the resulting videos and screenshots before completing the task.

---

## 4. Changelog

- **2026-12-16 (v3)**: Added unit tests in `tests/view-transition.test.ts` for `src/logics/lightbox-flip.ts` GPU FLIP geometry (matching aspect ratio + cover-cropped square-to-landscape `clip-path` + swipe-offset close) and `useNavTransitionActive`, and updated `tests/browser/ui-motion.spec.ts` to verify deferred Layer 2 photo upgrades mount cleanly right after GPU zoom settles with `CLS <= 0.01`.
- **2026-12-16 (v2)**: Added `tests/art-dots-wgsl.test.ts` validating `@vgpu/wgsl` resolution/minification of `src/components/art-dots.wgsl` and `src/logics/overlay-state.ts` ref-counting, alongside production browser checks verifying zero WebGPU/console errors when `ArtDots.vue` initializes or gracefully skips without an adapter, settled blur placeholder unmounting, and smooth 120Hz-friendly lightbox gestures.
- **2026-12-16**: Added HTTP cache/ETag/304 verification gates, Service Worker policy & `/admin` bypass checks (including `serviceWorkers: 'block'` default vs `'allow'` live SW test note), PWA manifest & dynamic `theme-color` checks, 4-tab idle prewarm / hydration-safe snapshot checks, and Slow 4G mobile progressive 3-layer photo upgrade assertions in `tests/browser/ui-motion.spec.ts`.
- **2026-12-15**: Added mobile (`390×844`) scrolled-page View Transition checks, `NoteMediaGrid` / prose lightbox morph verification, same-path filter transitions, slugged photo Previous/Next direction checks, and rapid theme-toggle concurrency assertions.
- **2026-12-14**: Created dedicated UI & browser testing specification mandating multi-location click-flow video recordings, screenshots, zero jank/flicker/CLS gates, multi-network throttling tests, and full light/dark theme coverage after every UI change.
