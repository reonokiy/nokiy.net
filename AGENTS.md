# Repository Agent Guide (`nokiy.net`)

This file defines mandatory engineering and UI rules for automated agents and contributors working in this repository.

> Note: `public/AGENTS.md` is the public reader guide served at `https://nokiy.net/AGENTS.md` for site visitors and external agents. This root `AGENTS.md` governs development of the repository itself.

## 1. UI & Design System (Mandatory)

- **Always read [`docs/design-system.md`](./docs/design-system.md) before modifying any UI-related file** (`src/components/**`, `src/pages/**`, `src/styles/**`, `src/app.vue`, `unocss.config.ts`).
- **Strictly Flat, Borderless Planar Design Language (`平面无框设计语言`)**:
  - **NEVER** introduce floating boxes, elevated cards, frosted glass (`backdrop-filter` / `backdrop-blur`), drop/glow/inset shadows (`box-shadow`, `shadow`, `shadow-*`), gradient card surfaces, hover scale-lift effects, or nested box-in-box containers.
  - **AVOID** stacked divider lines (`border-t`/`border-b`/`border-y`/`divide-y` piled across sections, cards, tabs, and inputs).
  - Structure all UI flat on the page plane (`#fff` / `#050505`) through whitespace, typographic opacity hierarchy (`op100` vs `op40`/`op35`), and borderless flat matte neutral tints (`bg-zinc-500/[0.07]` → `0.10` → `0.12`).
  - Functional overlays (dropdowns, datepickers, dials) must be 100% opaque flat matte sheets (`bg-[#f4f4f5] dark:bg-[#141416]`) — zero blur, zero shadow, zero stacked dividers.
- **Dynamic Maintenance of the Design Spec**:
  - Whenever you add, remove, or evolve any UI component, visual token, layout pattern, or styling rule, **update [`docs/design-system.md`](./docs/design-system.md) in the same change** so the design specification stays synchronized with the codebase.

## 2. Verification Before Completing Changes

Run the relevant checks after code or UI changes:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For UI changes, also verify that no forbidden floating styles were introduced:

```sh
rg -n "card-surface|backdrop-blur|backdrop-filter|box-shadow|\bshadow\b|shadow-" src/
```
