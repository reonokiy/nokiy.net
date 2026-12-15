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
| **Zero Jank / Stutter**        | Smooth, responsive transitions; no hydration warnings or console errors                             | No main-thread stalls, no redundant config/comment refetches, zero console/page errors.                                                                                                     |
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
   - Smooth BlurHash → full image transition without blank flash
   - No late-inserting ancestor slam or 0-comment skeleton collapse jump
   - Stable loading skeletons matching final geometry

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

- **2026-12-15**: Added mobile (`390×844`) scrolled-page View Transition checks, `NoteMediaGrid` / prose lightbox morph verification, same-path filter transitions, slugged photo Previous/Next direction checks, and rapid theme-toggle concurrency assertions.
- **2026-12-14**: Created dedicated UI & browser testing specification mandating multi-location click-flow video recordings, screenshots, zero jank/flicker/CLS gates, multi-network throttling tests, and full light/dark theme coverage after every UI change.
