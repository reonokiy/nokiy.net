# nokiy.net Design System Specification

This document is the authoritative UI design specification for **nokiy.net**.

> **Mandatory Compliance & Dynamic Maintenance**
>
> - **Before any UI change** (`src/components/**`, `src/pages/**`, `src/styles/**`, `src/app.vue`, `unocss.config.ts`), read and follow every rule in this specification.
> - **During any UI change**, keep this document dynamically up to date in the same commit/PR whenever introducing new visual patterns, tokens, component recipes, or intentionally adjusting existing rules. Design code and this specification must never drift apart.

---

## 1. Core Design Language: Flat, Borderless Editorial Plane (`平面无框设计语言`)

nokiy.net follows a monochrome, typographic editorial aesthetic (inspired by `antfu.me`) resting directly on a single flat page plane (`#fff` in light mode, `#050505` in dark mode) above the subtle animated `ArtDots` ambient canvas.

### 1.1 Hard Invariants

1. **Zero Floating Boxes (`禁止任何浮动框样式`)**: Every UI element must sit flat on the page plane. Never render floating cards, frosted glass panels, drop shadows, inset bevel highlights, gradient card surfaces, or 3D hover-lift containers.
2. **Avoid Stacked Divider Lines (`避免堆叠分割线`)**: Do not pile horizontal rules (`border-t`, `border-b`, `border-y`, `divide-y`) or underline-styled input lines across sections, cards, and forms. Rely on **whitespace**, **typographic opacity contrast**, and **borderless flat matte tints** (the same surface vocabulary as code blocks and inline hashtags) instead of drawing lines around every block.

#### Explicitly Forbidden

| Category                      | Forbidden Patterns                                                                                                              | Why                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Shadows & Elevation**       | `box-shadow`, `shadow`, `shadow-*`, glow shadows, inset bevel highlights (`inset 0 1px 0 ...`)                                  | Creates artificial z-depth and floating elevation.            |
| **Frosted Glass / Blur**      | `backdrop-filter`, `-webkit-backdrop-filter`, `backdrop-blur*`                                                                  | Turns panels into floating glass panes over `ArtDots`.        |
| **Card Surfaces & Gradients** | `.card-surface` (permanently removed), `linear-gradient(...)` / `radial-gradient(...)` fills on UI cards/containers             | Breaks flatness and introduces glossy/beveled box aesthetics. |
| **Boxed Content Wrappers**    | Wrapping notes, composers, EXIF blocks, or banners in bordered floating cards (`rounded-lg/xl/2xl` + `border` + shadow/glass)   | Creates heavy floating-box framing around editorial content.  |
| **Stacked Divider Lines**     | Piling `border-t`/`border-b`/`border-y`/`divide-y` rules across adjacent sections, link previews, EXIF blocks, tabs, and inputs | Visual noise; turns calm editorial pages into ruled forms.    |
| **Box-in-Box Nesting**        | Placing bordered input boxes inside an outer bordered form card                                                                 | Compounds visual clutter and floating layers.                 |
| **Hover Lift / Scale Pops**   | `hover:scale-*` or `scale(0.97)` pop-in on containers/cards/popovers, `hover:shadow-*`                                          | Simulates physical elevation off the plane.                   |
| **Soft Halo Focus Rings**     | `focus:ring-2`, `focus-within:ring-2`, translucent outer ring glows                                                             | Reads as ambient glow rather than flat matte interaction.     |

> **Scope clarification for photography & media**:
>
> - A dark legibility scrim directly inside an image tile (`PhotoGrid.vue` hover caption overlay) is a photographic caption treatment, not a UI card.
> - Full-screen media lightboxes (`PhotoViewer.vue`, `NoteMediaGrid.vue`, `src/app.vue`) use a flat solid dark canvas (`#050505` / `bg-black/90`) with **zero** `backdrop-blur`.
> - Thin structural left quotes remain permitted strictly for semantic quotations/reply nesting (`blockquote`, `NoteCard.vue` `.note-reply-quote`, nested `CommentItem.vue` replies).

#### Approved Planar Hierarchy (Use in Priority Order)

1. **Whitespace & Column Rhythm**: Align content cleanly to `--prose-max-width: 65ch` with generous vertical breathing room (`mt-16`, `space-y-*`) instead of divider lines.
2. **Typography & Opacity Steps**: Establish hierarchy and focus through ink contrast (`--fg-deeper` → `--fg-deep` → `--fg` → `--fg-light`), opacity (`op100` vs `op40`/`op35`), weight, and `tabular-nums`.
3. **Borderless Flat Matte Tints**: For interactive hit targets and self-contained embedded blocks (form inputs, link previews, code blocks, status notices), use flat neutral matte fills with **zero borders, zero shadows, and zero blur**:
   - Interactive fields & embedded blocks: `bg-zinc-500/[0.07]` resting → `hover:bg-zinc-500/[0.10]` → `focus:bg-zinc-500/[0.12]` (or `0.12` hover for clickable link previews).
   - Code blocks & Mermaid figures: flat `#fafafa` (light) / `#0e0e0e` (dark).
   - Inline code, smart links, and hashtags: flat `rgba(128, 128, 128, 0.11)` → `0.20` on hover.
   - Primary submit actions: flat high-contrast solid ink (`bg-zinc-900 dark:bg-zinc-100`), transitioning to flat matte disabled fill (`disabled:bg-zinc-500/[0.10]`).

---

## 2. Foundations & Tokens

### 2.1 Color System

| Token / Usage                 | Light Mode                  | Dark Mode                   | Notes                                                |
| ----------------------------- | --------------------------- | --------------------------- | ---------------------------------------------------- |
| Page canvas (`--c-bg`)        | `#fff`                      | `#050505`                   | Single flat plane; `ArtDots` sits behind at `z--1`.  |
| Ink — deepest (`--fg-deeper`) | `#000`                      | `#fff`                      | Primary headings, active tabs, focused values.       |
| Ink — deep (`--fg-deep`)      | `#222`                      | `#ddd`                      | Emphasized body, titles, strong text, input values.  |
| Ink — body (`--fg`)           | `#555`                      | `#bbb`                      | Default prose and secondary text.                    |
| Ink — light (`--fg-light`)    | `#888`                      | `#888`                      | Muted metadata and captions.                         |
| Flat matte surface (rest)     | `bg-zinc-500/[0.07]`        | `bg-zinc-500/[0.07]`        | Borderless inputs, link cards, reply banner.         |
| Flat matte surface (hover)    | `bg-zinc-500/[0.10]`–`0.12` | `bg-zinc-500/[0.10]`–`0.12` | Subtle flat hover state without borders or shadows.  |
| Flat matte surface (focus)    | `bg-zinc-500/[0.12]`        | `bg-zinc-500/[0.12]`        | Flat active/focused field state.                     |
| Opaque popover sheet          | `#f4f4f5`                   | `#141416`                   | Solid flat contrast surface for functional overlays. |
| Semantic — error              | `red-600` / `bg-red-500/8`  | `red-400` / `bg-red-500/8`  | Inline messages and borderless flat error notices.   |
| Semantic — success            | `emerald-700` / `emerald/8` | `emerald-400` / `emerald/8` | Inline confirmations and borderless flat notices.    |
| Semantic — draft / warning    | `orange-4`                  | `orange-4`                  | Draft banner (`WrapperPost.vue`).                    |

### 2.2 Typography

- **Sans**: `'Inter'` (`400–800` normal & italic) with CJK system/web fallbacks (`PingFang SC`, `Microsoft YaHei`, `Noto Sans SC` `400–800`, `Noto Sans JP` `400–800`).
- **Mono**: `'DM Mono'` (`400`, `500` normal & italic) for code blocks, inline code, slugs, dimensions, zoom readouts, and technical values.
- **Numeric alignment**: Always apply `tabular-nums` to dates, counts, character counters, EXIF readouts, and dials.
- **Measure**: Main editorial column is constrained to `--prose-max-width: 65ch`.

### 2.3 Corner Radius

- **Inputs, buttons, link blocks, notices, popovers**: `rounded` (`4px`), matching `.prose code` and inline chips.
- **Photography & media frames**: `rounded-sm` (`2px`) for sharp photo/video presentation.
- **Avoid large card radii** (`rounded-lg`, `rounded-xl`, `rounded-2xl`) on UI containers.

### 2.4 Motion, View Transitions & Anti-Flicker

- Prefer crisp `transition-colors` and `transition-opacity` (`150ms–200ms`).
- Route navigation uses native View Transitions (`src/styles/main.css` + `src/plugins/view-transitions.client.ts` + `src/logics/view-transition.ts` + `src/logics/motion.ts` + `src/app/router.options.ts`, with `experimental.navigationRepaint: false` in `nuxt.config.ts` so Nuxt's `beforeResolve` `rAF` guard never deadlocks for 100ms while `document.startViewTransition()` pauses rendering):
  - **Differentiated spatial hierarchy with spring curves (`--ease-spring` CSS `linear()` with `cubic-bezier(0.22, 1, 0.36, 1)` fallback)**:
    - Parent ↔ child depth transitions (`forward` / `back`) pair subtle depth scale recession (`scale(0.985)`) with a crisp `24px–26px` lateral glide (`210ms` out / `300ms` in);
    - Sibling tab transitions (`tab-right` / `tab-left`) use pure planar horizontal glide (`22px–24px`, zero scale shift, `190ms` out / `280ms` in) paired with a shared `1.5px` monochrome hairline indicator (`view-transition-name: vt-tab-indicator`) that morphs across `SubNav` / `AdminNav` tabs in lockstep;
    - Same-path query filter transitions (`filter`) apply a calm vertical micro-settle (`6px`, `240ms`) alongside `chip-pop` toolbar transitions;
    - Never use sequential fade-out followed by delayed fade-in, and freeze underlying element transitions during `html.theme-transition` (`transition: none !important`) so dark-mode toggles never cause per-frame style-recalc stalls underneath the View Transition.
  - **Viewport-bounded root snapshots & pinned stationary chrome**: Keep route snapshots on the viewport-sized `root` (avoiding tall-DOM GPU texture limits on mobile Safari and preserving exact scrolled viewport positions during fade-out), while pinning only small stationary chrome (`vt-header` when at `scrollY <= 2`, `vt-section-nav` + `vt-tab-indicator` for `SubNav` across section tabs and `AdminNav` across all `/admin/photos*` routes) and synchronizing scroll restoration synchronously before the new snapshot is captured.
  - **Safari swipe-back & exclusive scope safety**: Respect `PopStateEvent.hasUAVisualTransition` immediately without mutating root transition attributes, clean up on cancelled navigations, and mutually exclude `nav`, `theme`, and `viewer` transitions so concurrent clicks never clash or leak classes.
  - **Photo-only hero morphing & native lightbox physics (120Hz GPU compositor)**:
    - Route transitions (`/photos` ↔ `/photos/[rkey]`, `/admin/photos` ↔ `/admin/photos/[rkey]`) use `vt-photo` on concrete aspect-ratio boxes; whenever old and new rects share aspect ratio, `view-transitions.client.ts` sets `data-vt-photo-gpu="new" | "old"` to suppress UA per-frame `width`/`height` layout and double-snapshot crossfades, driving `::view-transition-group(vt-photo)` purely via GPU `transform` (`translate3d` + `scale`, `320ms` spring settle) while deferring `1200px` hero upgrade, adjacent preloads, below-the-fold `CommentSection` mount, `window.scrollY` reveal reads, and `PhotoHistogram` pixel scanning until the route transition settles. Scrolling `/photos/[rkey]` reveals caption, EXIF, RGB histogram, tags, navigation, and comments in a calm staggered cascade (`.photo-reveal-item`).
    - In-page fullscreen image lightboxes (`PhotoViewer.vue`, `NoteMediaGrid.vue`, `src/app.vue`) use pure GPU-composited FLIP (`src/logics/lightbox-flip.ts`: holds the inverted starting pose synchronously on frame 0 while the new Teleport DOM commits, then launches spring WAAPI `transform: translate3d(...) scale(...)` + optional `clip-path: inset(...)` + staggered controls rise on the next `rAF`) instead of `document.startViewTransition()`. Vertical swipe-to-dismiss couples drag offset with progressive downscaling (`1 → 0.82`), subtle horizontal follow (`dx * 0.45`), early chrome fade-out, flick-velocity commit (`shouldCommitSwipe`), and seamless `startScale` handoff into the closing FLIP morph; horizontal/zoomed edges apply Apple-style logarithmic `rubberBand` damping with spring snap-back and full-travel (`±44px`) photo slides. Never morph mismatched text/card layouts (`vt-note`/`vt-title` are forbidden).
  - **In-thread focus shifts**: Navigating between notes within the same thread skips full-page View Transitions (tracked live across both cached and rendered threads) and cross-fades opacity smoothly in-place.
- **Ambient Background (`ArtDots.vue` + `art-dots.wgsl`)**: Powered by Vercel `vgpu` (`@vgpu/core` + `@vgpu/wgsl` + `@vgpu/wgsl-std` simplex noise in WGSL) on a lazy-loaded WebGPU `<canvas>` (`h-[100lvh]`, DPR capped at `1.5`, GPU-instanced dot quads `draw(4, dotCount)` evaluating `simplex3d` once per dot in the vertex shader at native vsync, zero `dark:invert` CSS filter — dot luma `#cccccc` / `#333333` is passed directly as a uniform and redrawn synchronously before theme View Transition snapshots). Responds subtly in-shader to desktop fine-pointer proximity (gentle `5px` deflection + breathing alpha), expanding monochrome click ripples, and route-transition horizontal breeze impulses (`src/logics/motion.ts`), while automatically pausing `rAF` during scrolling, View Transitions, open dark lightboxes (`src/logics/overlay-state.ts`), hidden tabs, and `prefers-reduced-motion: reduce`, and exiting silently on browsers without WebGPU.
- **Zero Layout Shift (CLS) & Image Placeholders**:
  - Media containers (`NoteMediaGrid.vue`, `PhotoGrid.vue`, `photos/[rkey].vue`, `PhotoViewer.vue`, `PhotoFilmstrip.vue`, `PhotoMetadataForm.vue`) must reserve exact aspect ratios before images finish loading, paired with unified overscanned blurred LQIP placeholders (`getPhotoPlaceholderStyle` in `src/components/photos/helpers.ts`: `inset: -32px` + `filter: blur(20px) saturate(1.1)` for standard frames; `inset: -16px` + `filter: blur(10px) saturate(1.1)` for compact filmstrip tiles) inside `overflow-hidden` frames so blur kernels never bleed translucent light/dark edge halos or show raw pixelated blocks, fading out and unmounting from the DOM once loaded and skipping placeholder mount entirely on client revisits for sources already recorded loaded (`markPhotoSourceLoaded` / `hasPhotoSourceLoaded`) so returning to `/photos`, `/photos/[rkey]`, or `PhotoViewer` incurs zero `filter: blur(...)` GPU rasterization.
  - **Progressive 3-layer photo caching**: To avoid blurry downgrade flashes and multi-MB reloads on mobile Safari while preserving full-resolution lossless quality on inspection, photo detail and fullscreen lightbox frames stack three box-fitted zero-CLS layers (`z-0` BlurHash → `z-1` cached preview underlayer → `z-2` upgraded image, with delayed underlayer fade-out so there is zero brightness dip):
    - `PhotoGrid.vue` loads `800px` lossy (`:lossless="false"`) tiles and prewarms `1200px` lossy hero images on `@pointerdown` / `@pointerenter` / `@focus` (skipping on `saveData` / `2g` / `slow-2g`).
    - `/photos/[rkey].vue` reuses the already-cached `800px` lossy image as Layer 1 (`data-photo-layer="preview"`, 0ms paint) underneath a fast `1200px` lossy hero Layer 2 (`data-photo-layer="hero"`, `fetchpriority="high"`, SSR hydration-identical), and preloads adjacent photos at `1200px` lossy.
    - `PhotoViewer.vue` reuses the already-cached `1200px` lossy hero as Layer 1 (`data-photo-layer="preview"`) underneath the full-resolution `2400px` / lossless JXL Layer 2 (`data-photo-layer="full"`, `:lossless="true"`).
  - Comment lists (`CommentThreadList.vue`) only render loading skeletons when `expectedCount > 0`, preventing 0-comment pages from expanding and collapsing.
- **Mobile Touch Feel, Safe Areas, Dynamic `theme-color` & PWA**:
  - Keep touch interactions strictly flat and native-feeling (`src/styles/main.css`): disable browser tap highlight rectangles (`html { -webkit-tap-highlight-color: transparent }`), remove 300ms tap delay (`touch-action: manipulation` on `a`, `button`, `[role="button"]`, `[role="tab"]`, and clickable `.note-card`), and apply subtle flat opacity-only `:active` feedback (`a.item:active` → `0.82`, clickable `.note-card:active` → `0.78`) with transitions disabled under `prefers-reduced-motion: reduce`. Never add tap scale-pops, shadows, or outlines.
  - Respect notched/home-indicator safe areas with `viewport-fit=cover` (`nuxt.config.ts`) and `body` `env(safe-area-inset-left/right/bottom, 0px)` padding (`0px` on desktop).
  - Serve a monochrome standalone PWA manifest (`/manifest.webmanifest`, `#050505` background/theme) and keep browser/status-bar chrome flush with the flat canvas via a pre-paint and dynamically synced `<meta name="theme-color" data-dynamic-theme-color>` inserted ahead of static media fallbacks (`nuxt.config.ts` + `src/plugins/pwa.client.ts`): `#050505` when `html.dark` is active or any fullscreen dark lightbox (`[role="dialog"][aria-modal="true"]` / opening `vt-viewer`) is mounted, and `#ffffff` in light mode.
- Functional popovers animate with subtle opacity + short linear translate (`3px–4px`), never `scale(...)` bounce/pop.
- Respect `@media (prefers-reduced-motion: reduce)`.

---

## 3. Component Patterns

### 3.1 Navigation & Mode Tabs

- **Top-level section & admin tabs** (`SubNav.vue`, `AdminNav.vue`): Pure typography + opacity contrast (`opacity-100` active vs `opacity-20 hover:opacity-50` inactive) anchored by a single flat `1.5px` monochrome sliding hairline indicator (`vt-tab-indicator`, zero boxes and zero static per-item underlines) that glides smoothly across tabs via View Transition / GPU `transform`. Tabs stay on a single horizontal row (`flex-nowrap overflow-x-auto overflow-y-hidden` with hidden scrollbar and `shrink-0 whitespace-nowrap` links) and scroll horizontally on narrow viewports rather than wrapping; `SubNav.vue` scrolls the active tab into view and omits duplicate RSS links (RSS stays in `NavBar.vue`).
- **Footer** (`Footer.vue`): Stacks cleanly into two left-aligned lines on mobile (`flex-col gap-y-1 text-xs`) and returns to a single justified row on desktop (`sm:flex-row sm:items-center sm:justify-between sm:text-sm`) with `tabular-nums`, avoiding cramped side-by-side wrapping on narrow screens.
- **Compact mode tabs** (`CommentSection.vue` `Anonymous` / `Bluesky`): Match `SubNav.vue` with pure typography + opacity (`text-[var(--fg-deeper)] op100 font-medium` vs `text-[var(--fg)] op35 hover:op80`) and a matching `1.5px` spring-sliding hairline indicator, zero pill boxes.

### 3.2 Thread Focus & Active Item Emphasis

- **Note threads** (`src/pages/notes/[rkey].vue`, `NoteCard.vue`):
  - The current note sits directly on the flat plane at full opacity (`op100`, `--fg-deep`) with zero card wrapper and zero border lines.
  - Ancestors and replies recede to `op40 hover:op100 transition-opacity`, making the focused note unmistakable without adding boxes or divider lines.
  - Grid-animated `.note-thread-row` tracks constrain horizontal sizing (`grid-template-columns: minmax(0, 1fr)` with `min-width: 0` on `.note-thread-row-inner`), and stream note top metadata rows stay single-line (`flex items-center min-w-0`) with `min-w-0 overflow-hidden` on the forwarded badge and `shrink-0` on the external link icon so long source names truncate cleanly on mobile without overflowing the column or wrapping the icon onto a second line.

### 3.3 Forms & Inputs

- **Public comment composer** (`CommentComposer.vue`, `CommentBlueskyBar.vue`):
  - No outer card container and no internal divider lines.
  - Textarea, `Name`, `Website`, and Bluesky handle fields are independent borderless flat matte surfaces (`rounded border-0 bg-zinc-500/[0.07] hover:bg-zinc-500/[0.10] focus:bg-zinc-500/[0.12]`) separated by clean spacing (`gap-2.5`).
  - **Mobile anti-zoom typography**: All mobile text inputs and textareas use `>= 16px` (`text-base` / `text-base sm:text-sm`) so iOS Safari never auto-zooms the viewport on focus.
  - Submit button (`Post` / `Sign in`): borderless flat button (`rounded border-0`), solid high-contrast ink when enabled (`bg-zinc-900 dark:bg-zinc-100`) and flat matte fill when disabled (`disabled:bg-zinc-500/[0.10]`).
- **Operator / admin forms** (`PhotoUploadForm.vue`, `PhotoMetadataForm.vue`, `src/pages/admin/photos/index.vue`, `src/components/ui/*`):
  - Share the exact same borderless flat matte field vocabulary (`rounded border-0 bg-zinc-500/[0.07] hover:bg-zinc-500/[0.10] focus-within:bg-zinc-500/[0.12]`), avoiding stacked borders and focus halo rings.

### 3.4 Link Previews & Photography Metadata

- **Link previews & video previews** (`NoteLinkCard.vue`): Borderless flat matte block (`rounded bg-zinc-500/[0.07] hover:bg-zinc-500/[0.12]`), matching `.shiki` code blocks — zero borders, zero divider lines, zero shadow, zero hover scale-lift. YouTube and Bilibili video URLs render a flat 16:9 thumbnail preview with a solid flat play button (`bg-black/75`, zero blur/shadow) and platform badge, swapping in-place to the embedded player (`youtube-nocookie.com` / `player.bilibili.com`) only on click (0.000 CLS, zero third-party iframe load until clicked).
- **Photo EXIF & Histogram** (`PhotoExifPanel.vue`, `PhotoHistogram.vue`): EXIF metadata sits directly on the open flat canvas separated solely by whitespace (no card box and no top/bottom divider lines); the RGB histogram renders as a clean borderless `rounded` flat canvas beside it.

### 3.5 Banners, Notices & Auth States

- **Banners & notices** (`CommentSection.vue` reply-to banner, `PhotoUploadForm.vue` & `PhotoMetadataForm.vue` error/success status): Borderless flat matte tint (`rounded bg-zinc-500/[0.07]`, `bg-red-500/[0.08]`, `bg-emerald-500/[0.08]`) — zero borders and zero floating elevation.
- **Auth & session prompts** (`AdminShell.vue`): Open typography and whitespace directly on the flat canvas (`py-4 space-y-4`).

### 3.6 Lists & Queues

- Separate rows with clean vertical rhythm (`space-y-*`, `mt-*`) across `MixedTimeline.vue`, `ListPosts.vue`, `NoteStream.vue`, `src/pages/admin/photos/index.vue`, and `PhotoUploadForm.vue` upload queues — no stacked `divide-y` horizontal rules or bordered card stacks.

### 3.7 Functional Overlays, Popovers & Lightboxes

- **Popovers & pickers** (`UiSelect.vue`, `UiDateTimePicker.vue`, `UiTagInput.vue`, `UiLocationInput.vue`, `UiGearInput.vue`, `UiExposureInput.vue`):
  - 100% opaque flat contrasting matte sheets (`rounded bg-[#f4f4f5] dark:bg-[#141416]`) so overlapping controls stay crisp without borders, internal divider stacks, `backdrop-blur`, `shadow-*`, or scale bounce. `UiSelect.vue` progressively promotes its menu to the browser's native Top Layer (`popover="manual"` + `@starting-style` + `allow-discrete`) with CSS Anchor Positioning (`position-anchor`, `position-try-fallbacks: flip-block, flip-inline`) and automatic JS fallback.
- **Full-screen photo & image viewers** (`PhotoViewer.vue`, `PhotoFilmstrip.vue`, `NoteMediaGrid.vue`, `src/app.vue`):
  - Flat solid dark surface (`bg-[#050505]` or `bg-black/90`) and solid `#050505` filmstrip — **zero** `backdrop-blur`.
  - Wide-gamut & HDR headroom control: server raster transcoding (`server/infra/media/jxl.ts`, `server/infra/pds/photo-processing.ts`) preserves embedded Display-P3 / wide-gamut ICC profiles via `sharp().keepIccProfile()`; gallery & note thumbnails apply `.photo-hdr-restrained` (`dynamic-range-limit: constrained`) while expanded fullscreen lightboxes switch to `.photo-hdr-bloom` (`dynamic-range-limit: no-limit`).
  - Mobile & desktop dismiss ergonomics: use `touch-none cursor-pointer` on the backdrop so tapping outside the image frame (when not zoomed) and vertical swipe up/down (`> 56px`) both smoothly dismiss the lightbox without requiring the top-right close button. Active drag/pinch/pan and horizontal swipe gestures batch DOM `transform` and dedicated backdrop layer `opacity` updates via `requestAnimationFrame` with cached stage bounds (zero per-frame Vue re-renders, zero forced layout reflows, zero `background-color` repaints). `NoteMediaGrid` lightbox immediately displays the already-loaded display thumbnail and swaps in the higher-resolution image in-place once decoded (no blurry downgrade flash), while `PhotoViewer` stacks the cached `1200px` preview underlayer beneath the `2400px` / lossless JXL full image and acquires the shared dark overlay state (`src/logics/overlay-state.ts`) to sync browser `theme-color` to `#050505` and pause `ArtDots` while open.

### 3.8 Loading Skeletons

- `PageLoading.vue` skeletons mirror the borderless, divider-less geometry of their target views using flat neutral pulse bars (`bg-zinc-500/12 dark:bg-zinc-400/12`).

---

## 4. UI Change Verification Checklist

Before finishing any UI modification:

1. Verify zero forbidden floating styles exist under `src/`:
   ```sh
   rg -n "card-surface|backdrop-blur|backdrop-filter|box-shadow|\bshadow\b|shadow-" src/
   ```
   (Expected: zero matches.)
2. Audit visual density in both **light (`#fff`)** and **dark (`#050505`)** modes to ensure there are no stacked horizontal/vertical divider lines or floating card frames.
3. Confirm any newly introduced or altered UI pattern is documented in this file (`docs/design-system.md`).
4. Follow all browser verification gates in [`docs/testing-guidelines.md`](./testing-guidelines.md): test **light & dark themes**, **fast & throttled slow networks**, **multi-location click-flow video recordings** (verifying zero jank, zero flicker, zero CLS), and screenshots alongside `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm run test:browser`.

---

## 5. Changelog

- **2026-12-16 (v3.10 — Modern Web Platform Suite: GPU Scroll-Driven Reading Progress, OKLCH `light-dark()` Tokens, Display-P3/HDR Control, Web Share, VT Types L2, Popover+Anchor & Speculation Rules)**: Added pure-CSS GPU scroll-driven `1.5px` reading progress hairline (`ReadingProgress.vue` via `animation-timeline: scroll(root block)`) on blog posts and subtle `animation-timeline: view()` figure reveals (`main.css`); upgraded typography and layout primitives (`text-wrap: balance/pretty`, `text-autospace: normal`, root `scrollbar-gutter: stable`, `field-sizing: content` auto-growing textareas in `CommentComposer.vue`/`PhotoMetadataForm.vue`, `interpolate-size: allow-keywords` + smooth `details::details-content` disclosure, and `light-dark()` + `color-mix(in oklch, ...)` semantic monochrome tokens); preserved embedded Display-P3/wide-gamut ICC profiles across AVIF/WebP/JPEG transcodes (`jxl.ts`, `photo-processing.ts`) paired with CSS `dynamic-range-limit` (`constrained` in feeds/grids, `no-limit` bloom in lightboxes); added native `ShareButton.vue` (`navigator.share` with clipboard fallback) across posts, notes, and photo details; adopted View Transitions Level 2 `startViewTransition({ update, types })` + `:active-view-transition-type(...)` (`view-transition.ts`, `view-transitions.client.ts`, `logics/index.ts`, `main.css`); upgraded `UiSelect.vue` to native Top Layer `popover="manual"` + `@starting-style` + CSS Anchor Positioning; and added hydration-aware `<script type="speculationrules">` (`nuxt.config.ts`, `pwa.client.ts`) for cold/no-JS public document prefetch without emitting post-hydration SPA prefetch noise.
- **2026-12-16 (v3.9 — Tactile Spring Motion System, Shared Sliding Tab Hairline, Apple-Photos Lightbox Physics & Interactive `ArtDots`)**: Introduced shared spring curves, rubber-banding, dismiss visual coupling, flick-velocity detection, and ambient impulse channel (`src/logics/motion.ts`); differentiated parent↔child depth route transitions (`scale(0.985)` + lateral glide) from sibling tab horizontal slides and vertical filter settles (`src/styles/main.css`); added a zero-CLS `1.5px` sliding monochrome hairline indicator across `SubNav.vue`, `AdminNav.vue` (morphed in lockstep via `vt-tab-indicator`), and `CommentSection.vue`; upgraded `PhotoViewer.vue`, `NoteMediaGrid.vue`, `src/app.vue`, and `lightbox-flip.ts` with drag-to-scale dismiss (`1 → 0.82`), early chrome fade, velocity flick commit, `startScale` close handoff, logarithmic edge rubber-banding, and full-travel photo slides; added subtle desktop pointer deflection, expanding click ripples, and route-transition breeze impulses to `art-dots.wgsl` / `ArtDots.vue`; refined `ToggleTheme.vue` cross-rotating icon transition, `NavBar.vue` rising back-to-top & tactile press feedback, `photos/[rkey].vue` staggered `.photo-reveal-item` cascade, and `chip-pop` filter toolbar transitions.
- **2026-12-16 (v3.8 — Site-Wide Animation Fluidity: Zero-Deadlock View Transitions, GPU-Instanced `ArtDots` & Frame-0 FLIP Sync)**: Disabled Nuxt's `experimental.navigationRepaint` (`nuxt.config.ts`) to eliminate the deterministic `100ms` `rAF` vs `startViewTransition` deadlock on every route click; rewrote `ArtDots` (`art-dots.wgsl` + `ArtDots.vue`) as GPU-instanced dot quads (`draw(4, dotCount)`) running at native vsync (~300× less GPU ALU) with synchronous dark-mode snapshot redraws; froze underlying CSS transitions under `html.theme-transition` (`main.css`) and tightened `toggleDark` easing (`340ms`); unified route View Transitions into single-track GPU animations and tightened `slide-enter` (`0.42s` `translate3d`); fixed lightbox open FLIP frame-0 skip (`lightbox-flip.ts`), skipped cached `filter: blur(...)` placeholders across photo grids/details/viewers/notes (`markPhotoSourceLoaded`), deferred `/photos/[rkey]` off-screen `CommentSection` & `scrollY` read past route transitions, batched `PhotoHistogram` from 512→4 draw calls/frame (`histogram.ts`), removed `<Footer :key="normalizedPath">`, and scoped bare `transition` / `transition: all` rules.
- **2026-12-16 (v3.7 — Jitter-Free GPU FLIP Image Zoom & Transform-Only `vt-photo`)**: Replaced heavy `document.startViewTransition` full-viewport snapshots in `PhotoViewer.vue`, `NoteMediaGrid.vue`, and `src/app.vue` lightboxes with a pure GPU-composited FLIP zoom engine (`src/logics/lightbox-flip.ts`, zero pre-animation image waits, seamless finger-release close trajectory, and deferred `2400px`/JXL upgrade, `PhotoFilmstrip`, and adjacent preloads until after open zoom); upgraded route `vt-photo` transitions (`view-transitions.client.ts`, `main.css`) to `transform`-only GPU WAAPI animation (`data-vt-photo-gpu="new" | "old"`, zero UA `width`/`height` reflows) and deferred `/photos/[rkey]` `1200px` upgrade, adjacent preloads, and off-screen `PhotoHistogram` pixel scanning until after the route transition settles.
- **2026-12-16 (v3.6 — 120Hz Frame-Rate Optimization & Vercel `vgpu` WGSL Background)**: Replaced PixiJS + CPU `simplex-noise` + `dark:invert` in `ArtDots.vue` with a lazy-loaded `@vgpu/core` + `@vgpu/wgsl` WebGPU WGSL fragment shader (`src/components/art-dots.wgsl`, 30fps paced, `1.5×` DPR cap, auto-pausing on scroll/View Transitions/lightboxes/reduced motion, zero `dark:invert`); unmounted settled `filter: blur(...)` placeholders after load across `PhotoGrid.vue`, `NoteMediaGrid.vue`, `PhotoFilmstrip.vue`, `photos/[rkey].vue`, and `PhotoViewer.vue`; replaced per-frame `useWindowScroll()` reactivity in `NavBar.vue` and `photos/[rkey].vue` with threshold-only passive listeners; replaced `document.body` subtree `MutationObserver` in `pwa.client.ts` with `src/logics/overlay-state.ts`; upgraded lightbox drag/pinch/pan/horizontal-swipe gestures (`PhotoViewer.vue`, `NoteMediaGrid.vue`, `src/app.vue`) to `rAF`-batched direct-DOM compositor updates with cached stage bounds; skipped mobile `NoteLinkCard.vue` `ResizeObserver`; added `content-visibility: auto` on `NoteStream.vue`/`ListPosts.vue`, `overscroll-behavior-x: contain` on `SubNav.vue`/`PhotoFilmstrip.vue`, and removed the 50ms prose image click delay in `src/app.vue`.
- **2026-12-16 (v3.5 — Mobile Touch Feel, PWA/Dynamic `theme-color` & Progressive Photo Caching)**: Added flat mobile touch ergonomics (`-webkit-tap-highlight-color: transparent`, `touch-action: manipulation`, subtle `:active` opacity feedback, and `env(safe-area-inset-*)` padding in `src/styles/main.css`), standalone monochrome PWA manifest (`public/manifest.webmanifest`) + `viewport-fit=cover` + pre-paint & live-synced `<meta name="theme-color" data-dynamic-theme-color>` (`nuxt.config.ts`, `src/plugins/pwa.client.ts`), and 3-layer zero-CLS progressive photo caching (`PhotoGrid` `800px` + `pointerdown` hero prewarm → `/photos/[rkey]` `800px` underlayer + `1200px` lossy hero → `PhotoViewer` `1200px` underlayer + `2400px` / lossless JXL).
- **2026-12-15 (v3.4 — Bilibili/YouTube Video Previews & Progressive Note Lightbox)**: Added shared YouTube/Bilibili video URL parsing (`shared/video-links.ts`), YouTube oEmbed + Bilibili view API (`b23.tv` redirect expansion & `hdslb.com` Referer support) in `server/infra/link-preview.ts`, flat click-to-play 16:9 video preview cards in `NoteLinkCard.vue`, and progressive already-loaded thumbnail → high-res in-place swap in `NoteMediaGrid.vue` lightbox.
- **2026-12-15 (v3.3 — Mobile Lightbox Gestures & Comment Anti-Zoom)**: Fixed mobile backdrop tap-to-close (including iOS Safari touch tap handling and `cursor-pointer`) and added vertical swipe-up/down-to-dismiss with drag feedback (`touch-none`) across `PhotoViewer.vue`, `NoteMediaGrid.vue`, and `src/app.vue`; raised mobile font size on comment inputs/textarea (`CommentComposer.vue`, `CommentBlueskyBar.vue`) and admin search input to `16px` (`text-base`) to prevent iOS Safari focus auto-zoom.
- **2026-12-15 (v3.2 — Unified Overscanned LQIP Image Placeholders)**: Unified pre-load image placeholder rendering across `NoteMediaGrid.vue`, `PhotoGrid.vue`, `photos/[rkey].vue`, `PhotoViewer.vue`, `PhotoFilmstrip.vue`, and `PhotoMetadataForm.vue` via `getPhotoPlaceholderStyle` using fixed-pixel negative-inset overscan (`inset: -32px` + `blur(20px) saturate(1.1)`, or compact `inset: -16px` + `blur(10px) saturate(1.1)`), eliminating raw unblurred mosaic blocks in note media and translucent edge-halo bleeding in photo grids/viewers, fading `PhotoGrid` placeholders out on load, and upgrading new server-side placeholders (`server/infra/pds/placeholder.ts`) to `32px` max-edge WebP (`quality: 55`).
- **2026-12-15 (v3.1 — Mobile Safari & Complete View Transition Hardening)**: Replaced full-height `.vt-main`/`.vt-page-content` snapshots with viewport-bounded `root` snapshots + small pinned chrome (`vt-header`, `vt-section-nav` across both `SubNav` and all `/admin/photos*` routes), synchronized scroll restoration before snapshot capture (`src/app/router.options.ts`), fixed Safari `hasUAVisualTransition` swipe-back handling, cancelled-navigation cleanup, `toggleDark` large-viewport radius and concurrent scope exclusion, slug-aware photo Previous/Next direction and hero matching, `PhotoViewer` concrete aspect-ratio BlurHash frame and overlapping slide transitions, same-path query `filter` transitions, and shared-element View Transitions for `NoteMediaGrid` and global prose image lightboxes.
- **2026-12-14 (v3 — Anti-Flicker & Zero-CLS Motion Rules)**: Documented simultaneous overlapping View Transitions, `.vt-main` vs `.vt-page-content` anchoring, photo-only hero morphing, in-thread seamless focus shifts, aspect-ratio media reservation, zero-comment skeleton suppression, and cross-referenced mandatory video/network/theme verification in `docs/testing-guidelines.md`.
- **2026-12-14 (v2.1 — Mobile Layout & Typography Polish)**: Constrained `.note-thread-row` grid tracks (`minmax(0, 1fr)` / `min-width: 0`) and kept forwarded note headers single-line (`NoteCard.vue`), made section/admin tabs single-line horizontally scrollable (`SubNav.vue`, `AdminNav.vue`) while removing the duplicate `SubNav` RSS link, stacked `Footer.vue` cleanly on mobile (`flex-col sm:flex-row`, `text-xs sm:text-sm`), and completed webfont weights (`Inter` `400–800`, `DM Mono` `400–500`, `Noto Sans JP` `400–800`).
- **2026-12-14 (v2 — Borderless / Zero-Divider Refinement)**: Removed stacked horizontal and vertical divider lines across note threads, link previews, comments section/tabs/composer, photo EXIF/histogram, admin views, and UI popovers. Standardized on whitespace, typographic opacity contrast, and borderless flat matte tints (`bg-zinc-500/[0.07]`) matching the site's native code blocks and inline tags.
- **2026-12-14 (v1 — Flat Planar Baseline)**: Established dedicated `docs/design-system.md` enshrining the strictly flat / planar editorial design language (`平面设计语言`). Permanently removed `.card-surface` frosted glass cards and eliminated all drop shadows, `backdrop-blur`, gradient card fills, focus ring halos, and floating boxes.
