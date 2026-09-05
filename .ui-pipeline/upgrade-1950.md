# UI 1.95.0 execution record

Baseline: v1.94.0 / 4077af7. Approved plan: growth-ui-upgrade-plan-2026-09-05.md (2026-09-05).

Scope: all authorized Web surfaces, native views, report/email presentation and PWA display checks. Product logic, APIs, permissions, notification policy and excluded areas remain frozen.

## Progress

- [x] P0 Baselines and behavioral contract inventory: 138 viewport/state captures; 102 frontend API/form/route contracts and 87 backend implementation hashes.
- [x] P1 Scoped visual system and three pilot screens: implemented and browser verified.
- [x] P2 Core pages: implemented; real isolated CRUD and view-refresh workflows verified.
- [x] P3 CPS role-specific views and forms: implemented; original amounts, optimistic locking, scope and PATCH verified.
- [x] P4 ASO six tabs and imports: implemented; real upload and API atomicity verified.
- [x] P5 Reports, administration, notifications and AI: implemented; actual exports, role matrix and dialogs verified.
- [x] P6 Native views and report/email presentation implemented; full native typecheck and offline email rendering passed; PWA assets unchanged.
- [x] P7 Functional comparison, accessibility and performance investigation complete; release-ready (CI/public confirmation recorded in the persistent delivery report).

Evidence directory: /private/tmp/growth-ui1950-proof. No completion claims until the corresponding checks finish.

Native limitation: CLT typecheck is the agreed local gate; simulator/XCTest evidence is not available.

User requested the adversarial/stress/visual-motion campaigns only after implementation was complete. Those campaigns were held during implementation and then executed against the complete candidate; findings were fixed and retested.

## Completed post-implementation evidence

- Backend 619/619, frontend 42/42, all-module iOS typecheck; safe preview build.
- ui-acceptance passes with explicit refined shell 48/208 dimensions (legacy dimensions retained).
- 138 matched before/after states: visible control and field counts identical, console/overflow zero.
- 341 motion/layout states, 42 mobile typography states, 4 label-boundary states and 24 filter-indicator states pass.
- Contrast: 7,924 text samples per theme, plus 584 dialog samples, zero failures; keyboard audit zero findings.
- 5 actual isolation personas / 44 UI states / 10 API checks; 176 synthetic permission combinations / 2,816 assertions.
- Nine core real browser/API scenarios passed; synthetic fixture cleanup verified. Report generation transport mocked to avoid replacing an existing report; report editing and PNG/Word/MD exports real.
- Regression guard self-proof: actual old annual-modal source, old AI hook, old notification copy, missing reduced-motion transition props, centered edge labels and wrapped filter indicator all produce red checks.
- Bounded API load: 56/56 requests, zero errors, 1/2/4 concurrency p95 54.93/40.17/46.25ms. No production load.
- First comparison revealed an approximately 340ms LCP delay in the initial changelog modal. Controlled experiments identified the modal opacity fade. Text now stays opaque from the first entry frame; geometry motion remains. A further 27 interaction states and CSS mutation guards pass.
- Comparable returning-user comparison: 36 samples, no visible modal, console/request violations zero, long tasks zero, CLS <0.001. Raw CPS LCP still exceeds the relative 10% threshold because its largest candidate changed from the 14.5px subtitle to asynchronous data text after the subtitle was reduced to 13px. The red raw result is retained, not relabeled green. Same four-metric data display plus two animation frames: cold 245.2→239.4ms (-2.37%), warm 131.1→132.8ms (+1.30%). This supports no demonstrated same-content performance regression; it is not a claim that every LCP metric improved or a real-user TTI/INP measurement.
- Public login/register additionally verified in 16 two-theme/viewport states: 120 contrast samples and 164 Tab steps pass; no form entry or submission.
- Final release gate sequence completed: backend 619, frontend 42, ui-acceptance, two-theme contrast (7,924 samples per theme), all-module iOS typecheck. No application source changes after the gate sequence; final public-page audit tooling only.
- All UI browsers and Vite stopped before performance measurements; isolation backend restarted after presentation-only email change. Resource guard interruptions and partial samples retained; browser cold/warm pairs use fresh Chrome processes in both final builds.

No real account changes or real outbound notifications were made. Runtime sources remain scoped to presentation except the two proven pre-existing frontend reachability/permission-request bugs. No backend business behavior changed.

Persistent delivery and evidence: /Users/leo/Documents/Codex/2026-08-23/growth-system-users-leo-workbuddy-20260421163042/outputs/growth-ui-1950-delivery.md and growth-ui-1950-evidence/.
