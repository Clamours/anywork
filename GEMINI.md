# Engineering & UI Quality Standards (AnyWork)

These guardrails are always active alongside `AGENTS.md` and also preserve critical `AGENTS.md` Taste invariants that exceed the 24 KB single-file rule cap.

## 1. Solid Architecture — No Band-Aid or Patchwork Design

- Fix root causes at the owning abstraction layer (contract schema, Effect service, or shared runtime/logic module). Never ship caller-side hacks, superficial UI workarounds, or duplicated state to paper over a broken boundary.
- Keep transports thin: `ws.ts` RPC handlers, HTTP routes, and MCP tools only decode input, call one service method, and map errors. Keep orchestration pure and UI dumb.
- Every protected client mutation must flow through `createEnvironmentRpcCommand` with `CLIENT_GUARDED_RPC_SCOPES` in `packages/contracts` and gate UI availability with `permissionAtom`. Keep raw RPC clients inside `rpc/`.
- Protect data integrity on lossy or destructive flows: never allow inline editing on truncated/partial previews, never silently overwrite user files or skills, and require explicit confirmation for destructive restores or overwrites.

## 2. Strict Workspace & Filesystem Boundary Containment

- Never resolve user document/template/import/snapshot paths against `process.cwd()` or internal server/app directories (e.g., never emit user files under `apps/server/`).
- Every user-facing file read, write, create, rename, trash, or version-restore operation must resolve against an explicit workspace/space root and enforce canonical path containment (blocking traversal and out-of-workspace targets) before touching disk.

## 3. Native T3 Design Language & Commercial-Grade UI Craft

- Before building or modifying any UI surface, inspect the closest native T3 reference screen (especially Settings views, `ChatView`, and `apps/web/src/components/ui`) and match its typography scale, surface hierarchy, borders, radii, spacing density, and contrast.
- Zero "Vibe Coding" clutter or foreign styling: do not introduce off-brand palettes, unrequested serif fonts, hardcoded accent/background colors, decorative gradients, heavy drop shadows, or oversized filler cards.
- `apps/web/src/components/ui` primitives own their styling (`shadcn/no-restyle`). Use existing `variant`/`size` props instead of restyling via `className`; put layout classes on parents.
- Keep layouts disciplined with no unintended empty columns, dead whitespace, or broken alignment. Verify significant UI changes in a real rendered client against native T3 pages before finishing.

## 4. Strict Conformance to T3 Code Conventions & Multi-Surface Completeness

- **Effect & Types**: Use `Effect.fn("Service.operation")` for reusable Effect functions (not wrappers around `Effect.gen`). Prefer inferred types; never use `any`.
- **React & Mobile**: Derive state in render and act in event handlers instead of syncing state in `useEffect` (`t3code/no-unreasoned-state-sync`). Maintain 100% React Compiler coverage (`0` bailouts) and Hermes compatibility on mobile (e.g., avoid `Array#toSorted()`).
- **No Half-Finished Changes**: Keep Web, Desktop, Mobile, Contracts, CLI, and all shipped i18n locales aligned (`vp run i18n:check`, `vp run i18n:untranslated`). Remove dead routes, orphaned files, and unused dependencies (`vp run knip:check:files`).
- **Self-Audit Before Handoff**: Before declaring substantial work done, audit your own diff for architectural shortcuts, path/permission edge cases, and stale references, and verify with `vp fmt`, `vp lint --report-unused-disable-directives`, targeted package `typecheck`, and focused tests.
