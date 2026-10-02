# Ordinary product correctness review — 2026-10-02

## Scope and status

This is an independent, ordinary functional review of numeric presentation and project-filter interaction. It starts from remote commit `6706f52948a063cef72810bb8103720cd7d78387`. All 646 baseline blobs were independently checked against the remote Git tree before work began.

The previously blocked security/adversarial review remains incomplete. This report does not complete the requested role-based security review, certify authorization boundaries, or reuse work from the blocked task. No authorization, session, backend, CI, or deployment code is changed here. Only synthetic component data was used; no production service or real account was exercised.

## Pass 1: Numeric correctness and reporting consistency

1. **CPS missing values were presented as recorded zero or invalid numbers.** The CPS amount/rate/count helpers converted `null`, `undefined`, and empty strings to zero; malformed values could display `NaN` or `Infinity`. This contradicted the existing shared formatter's explicit unknown-versus-zero contract. The CPS helpers now reuse that existing missing-value classification and display `—`, while preserving valid zero, numeric strings, precision, negative values, and existing units. This is a formatter-contract regression test, not a claim that a production payload was observed with each invalid value.
2. **Scenario revenue colors were reversed.** A synthetic +20-yuan income change displayed the risk/down color, while a -20-yuan change used achievement/up. The direction-to-color mapping is corrected without changing amounts or calculations. Rendered tests cover both themes, positive/negative movement, neutral zero, and inactive scenarios. The card is exported by name solely to allow direct component testing.

## Pass 2: Keyboard, repeated selection, and optional-state robustness

3. **Project lens tabs did not implement their advertised keyboard interaction.** Every tab was in the Tab sequence, and Left/Right/Home/End did not move focus or selection. The selected lens is now the single tab stop. Arrow keys wrap at both ends, Home/End select the edges, and handled keys prevent scrolling. Tab remains unhandled so users can leave the control. Mouse selection remains supported.
4. **Omitting optional counts caused an infinite render loop.** The default `counts = {}` created a new effect dependency on every render, while the layout effect always set a new indicator object. A stable empty default removes the loop. This is a reproducible optional-prop defect; the existing ProjectPage caller already supplies counts, so no claim is made that its usual populated flow crashed.

## Verification

Runtime: Node 22.23.3. Frontend dependencies were installed from the existing npm registry cache with `npm ci --offline --ignore-scripts --no-audit --no-fund`; package manifests and lockfiles are unchanged.

- Baseline reproduction under Node 22: **15 failed, 2 passed** across the three new test files, before behavior fixes. The only baseline instrumentation was exporting the existing forecast-card function.
- After fixes: **17/17 new tests passed**.
- Independent pre-publication review of this seven-file change also replayed the **17/17 new tests successfully** under Node 22.
- Expanded ordinary regression set: **60/60 tests passed across 14 files**.
- `npm run lint`: passed.
- `npm run build`: passed, including the repository's prebuild CSS parser check. Vite retains a non-fatal warning about the existing large Ant Design vendor chunk.

Reproduce the selected ordinary regression run from `frontend/`:

```sh
node node_modules/vitest/vitest.mjs run --environment jsdom --maxWorkers=2 \
  src/utils/format.test.js src/utils/cpsFormat.test.js \
  src/utils/refundRatePresentation.test.js \
  src/components/ui/DeltaPill.test.jsx \
  src/components/ui/ProjectListKeyboard.test.jsx \
  src/components/ui/ProjectFilterBarKeyboard.test.jsx \
  src/components/ui/Sparkline.test.jsx \
  src/components/ui/GalleryFocus.test.jsx \
  src/components/ui/PanelModalDirty.test.jsx \
  src/components/ui/SurfaceModal.test.jsx \
  src/components/ui/SurfaceModalSubmitLock.test.jsx \
  src/components/cps/CpsForecastCard.test.jsx \
  src/pages/ForecastPresentation.test.jsx \
  src/theme/chartAxisContrast.test.js
npm run lint
npm run build
```

## Remaining limits

- These are focused component/DOM tests, not an exhaustive product or all-role simulation.
- No local real-browser visual pass was attempted because this environment's previously established browser IPC restriction remains in effect. Responsive layout and actual assistive-technology behavior are not certified by jsdom.
- Backend, native iOS, real-database, and security suites were not directly run in this ordinary-only task. Existing branch CI is unchanged and may run its usual baseline checks after publication; those results do not complete the blocked review.
- Publication and exact-commit CI status are reported separately. No merge or deployment is part of this change.
