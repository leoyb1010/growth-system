# Ordinary product audit, 2026-10-02

## Scope and safety

Baseline: `752e63940122c7d82afecc694b48ad197fcc32a7` on the existing `codex/audit-growth-system-20261001` branch. Default `main` was rechecked at `21a78d0ab7b0cfe340c1cd299c9aa2db9096aec1`. All 650 baseline blobs were materialized with Git blob SHA verification; unchanged modes, binaries, and symlinks are preserved by publication against the remote base tree.

This work is ordinary functional, business, and UI correctness. The previously restricted security/adversarial analysis remains unperformed. No new security/authorization analysis, blocked patches, Security Cloud, production systems, real accounts, external transactions, schema changes, dependencies, or deployment changes are part of this work. Existing routine regression suites and CI remain unchanged in scope. Repository-frozen archive/private-domain/high-intent areas are excluded from new exploration.

## Round 1: inventory, reproduction, minimal repair

- Inventoried routes and discoverable UI controls in `2026-10-02-product-coverage.json`. This explicitly distinguishes discoverability from execution; it is not a claim that every button was individually tested.
- Reviewed the ordinary path from top-bar entry menus to four page forms, query consumption, form reset, cancel, submission, and list refresh. The same-page entry marker never became ready again after its first use. Closing a first create form and selecting that same top-bar entry again left the form closed.
- A React/MemoryRouter harness executes each production page's exact entry effect. Before the fix, all four repeat-entry cases failed while all four cross-page ownership cases passed. After the fix, all eight pass. The harness is logic evidence, not a browser integration substitute.
- Fixed only the entry marker lifecycle in KPI, project, monthly task, and achievement pages. The owning-path check remains first; only `entry` is removed from query parameters; filters remain intact. No existing records or calculations are changed.

## Round 2: independent review and interruption checks

An independent reviewer checked the four runtime changes and reran the eight focused contracts. They confirm repeated entry three times, Close/Cancel, preserved query filters, no consumption by a still-mounted old page, and Back without a phantom new form. Existing metric formatting, revenue direction colors, project lens keyboard, modal submit locking, unsaved form handling, request races, and session cleanup regressions were retained in the aggregate suite.

A new ordinary browser helper extends the existing isolated CI smoke. Its intended executable flow is:

1. Synthetic login and startup dialog dismissal, desktop/mobile
2. Sixteen ordinary page surfaces: dashboard, today, week, KPIs, projects, monthly tasks, achievements, data entry, weekly reports, forecast, users, departments, audit logs, agent administration, CPS, ASO
3. Screenshots, actual visible-control inventories, no error-boundary/uncaught exception, and viewport overflow checks
4. Desktop top-bar entry → Close → same entry, repeated for each of the four repaired pages
5. Empty form validation → filled create → double click → real HTTP → one disposable SQLite record → refreshed UI → browser reload with preserved row
6. Back/Forward route restoration and mobile data-entry target/font validation

These are synthetic local data with the real application/API/database; they are not browser network mocks. They do not exercise live providers, deliveries, exports to third parties, or permissions beyond the existing synthetic administrator's normal product use. Browser execution and screenshot results must be taken from the workflow for the published commit, not inferred from the script.

## Local verification

Node 22.23.3, locked dependencies installed without lockfile edits:

- Frontend baseline: 161 tests passed
- Regression before repair: 4 failed, 4 passed
- Frontend final: 169 tests passed across 42 files; lint and production build passed
- Backend final aggregate: 778 passed, 1 skipped, 0 failed (779 total)
- An earlier backend aggregate had a test-runner IPC deserialization failure; its isolated retry passed 2/2, then the full aggregate was rerun successfully. The retry alone was not treated as aggregate success
- Browser helper syntax checks and `git diff --check` passed

Build reports the existing large Ant Design vendor-chunk warning; no dependency churn or speculative chunk restructuring was introduced. The cloud interactive browser refused the local preview with `ERR_BLOCKED_BY_CLIENT`; a documented preview facility was unavailable. Thus no local browser screenshot or local visual-compliance claim is made. The existing isolated GitHub Actions job supplies real browser/SQLite evidence and native iOS/Postgres regression coverage, subject to its exact-commit result. Screenshot acceptance and final workflow status are reported after publication.

## Publication constraints

`auto-deploy.yml` is triggered by `main` or manual dispatch, not this audit branch. Only the pre-existing audit branch may be fast-forwarded, after a fresh expected-head check. There is no merge, main update, deployment, or service/database access. Workflow files are unchanged. Final remote SHA and exact-SHA terminal workflow results are required before declaring publication verified.

## Browser-discovered reduced-motion correction (2026-10-03)

The expanded ordinary journey uncovered an actual entry-dropdown defect under the system reduced-motion preference. After animation completed, the trigger was still hovered/open, but the popup's final inline top and bounding rectangle were 10043px in a 1000px viewport. Captured computed style had opacity 1, transform none, and no transition-phase class. This was not treated as a passing browser run or fixed by weakening the visibility gate.

The universal reduced-motion stylesheet forced a nonzero 0.01ms transition duration on every element. Because the default transition property is `all`, this also animated temporary top/left writes made by Ant's synchronous popup alignment measurement. The previous -10000px staging rectangle then contaminated the calculated offset. The narrow repair uses exactly zero transition duration in that reduced-motion rule, while retaining the existing tiny animation duration for lifecycle events. Normal-motion styles, data, routes, forms and APIs are unchanged.

Added a failing-before/fixed-after CSS contract and an actual browser position-measurement probe alongside the full repeated entry/create/reload journey. The test now waits for real in-viewport popup geometry and records menu/failure DOM. Final exact-commit browser results must verify the correction before calling this resolved.
