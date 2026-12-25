# ISEmoTalk - Phase 2B-2 Part 1 (audited)

## Prerequisites and application order

This is an incremental patch for the already audited Phase 2A integrated package and Phase 2B-1. It does not replace those packages. Apply with Part 2 (the live CallsPage) before running full acceptance. If applied alone, the list routes remain explicitly labeled legacy demo; detail routes query the actual backend and never fall back to a mock record. Old mock IDs might return a real 404. The upload provider's successful creation notice is consumed by the upcoming live CallsPage, not the old list.

## Changes

- Start AppShell from the audited 2A version, reuse manualSystemStatusQueryOptions and preserve skip link, Radix Trigger, mobile focus handling, scrollable sidebar, resize and route-close logic. Add the shared upload button. Mobile upload is handed off after drawer close, with focus restoration to the mobile menu trigger (browser QA still required).
- Mount exactly one UploadModalProvider in App under the existing router and QueryClientProvider. Preserve route error boundary, lazy named exports and the legacy list/analytics banners until those screens actually migrate. Replace detail route with CallPreviewPage.
- Validate returned call identity, basic response shape and status. No mock fallback. Poll detail only for queued/processing, never worker readiness, stop on query error. Use explicit refresh, 404/error states and cancellable GET requests.
- Actual native audio controls with a same-origin API URL, retry playback on error, reset error state when media or attempt changes. Distinguish seeded synthetic WAV fixtures from user-uploaded audio analyzed in mock mode.
- Display authoritative processing status/progress/error and model-only summaries. Display actual human verdict separately from original model top-1, unresolved edited/ABSTAIN count, original text (including empty string) and original speaker. Separate JSD, explicit flag and legacy conflict alerts. Preserve nullable metrics. Paginate the read-only utterance preview in batches of 50 (loaded DTO remains in memory).
- Retry only failed calls, guard repeated submission, no automatic mutation retry/reconnect. Validate returned call ID; refresh calls, detail and analytics on either success or failure. An ambiguous retry outcome is surfaced; explicit user confirmation required before another retry. No server-side idempotency added. Export links are available only for ready records.
- Added pure callPreview helpers and nine focused tests; no server, inference, dependency or legacy data modifications.

## Verification (sandbox)

- 44/44 native Node tests passed: existing 21 Phase 2A helpers + 14 Phase 2B-1 helpers + 9 new preview tests. Tests use a thin Vitest-to-node:test compatibility export and mocked fetch with actual Response/AbortSignal. They are included in the usual Vitest configuration on the real repository.
- Strict TypeScript check for the pure modules and these tests passed (temporary test declaration shim). 13 TS/TSX sources transpiled without syntax diagnostics. This is not a full React TypeScript or Vite build.
- React, TanStack and Vite real dependencies are not available in the sandbox; 4 existing TanStack lifecycle tests and full browser checks remain pending here.
- Minimal detail shape checks are not complete DTO runtime validation. No browser rendering or audio playback was tested in this sandbox.

## Part 2 integration requirements

- Replace CallsPage with live API data; remove the two list route legacy banners only then. Keep Analytics legacy banner until 2D.
- Preserve these audited App.tsx/AppShell.tsx/CallPreviewPage.tsx; only patch list-route wrappers as needed. Shared modal provider should not be duplicated.
- Consume location.state.createdCallId from the upload provider, reset filters/pagination and show accepted call ID; ensure no false success or mock fallback.
- Bind queue helpers, status/error-aware polling, actual global counts vs filtered totals, all supported filters and nullable metrics. Retry/delete should invalidate relevant caches on uncertain responses, prevent duplicate clicks, and avoid destructive actions on processing calls.
- Confirm actual backend tests, all frontend tests, production build, manual worker checks, mobile drawer-to-upload focus transition, real audio/error recovery, missing ID -> 404, retry transitions, and no export from processing/failed records. Expected local Vitest count before Part 2 adds its tests: 137 (89 backend + 23 Phase 2A + 16 Phase 2B-1 + 9 Part 1). Python 16 tests previously passed; unchanged.
