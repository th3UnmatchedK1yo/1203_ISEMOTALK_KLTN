# ISEmoTalk Phase 2A-1 - audited frontend foundation

Target: Phase 1 integrated audited backend, locally verified 89/89 Vitest + 16/16 pytest by the user. Frontend baseline inspected at main cbc8714d1c90ca0056399a52e7082aa9647b7dfd. This package adds only the new API/contract modules and their tests, updates Vite/Vitest configuration, and does not modify server/, inference/, existing UI, mockData.ts, types/index.ts, utils.ts, database or model artifacts.

## Audit decisions

- Exact wire DTOs from the cumulative Phase 1 ZIP: originalText/originalSpeaker and all analytics keys emitted by the current backend; unreviewedEditedCount is on AnalyticsAttentionItem, not CallListItem. No fabricated channel/waveform fields. Keep model metadata status separate from call provenance. Nullable conformal set is unavailable, not automatically legacy. No-alert false on audio-only does not mean both modalities were assessed. `metadataStatus=complete` is a serving metadata marker, not scientific validation or an attestation of real inference.
- `requestJson` handles structured errors, HTTP 204 (delete only), invalid/empty successful responses, cancellation at fetch and body-read stages, and network failures. Non-JSON gateway errors do not expose raw HTML. No automatic mutation retry or inference API key in frontend. Responses are checked for a JSON object; full runtime DTO schema validation is not implemented.
- `reviewsCsvUrl({ids: []})` rejects accidental export-all; omit `ids` deliberately to export all. Export filter support follows backend endpoints exactly.
- `summarizeSystemStatus(data, isError, isFetching)` supports unchecked/checking states. Reachable does not mean ready. Real means reported adapter mode, not proof of a frozen RA-ALSER checkpoint. Both GET /api/system/status and GET /api/inference/warmup can wake a remote worker. In 2A-2 use a manual query (`enabled:false`, no automatic retries/refetch intervals/focus/reconnect); show last checked time and stale status if applicable. Never trigger from AppShell mount or Upload modal open.
- `hasModalConflict` matches backend domain fallback rules, including explicit false overriding JSD and legacy confidence threshold.
- `buildReviewRequestBody` requires original call ID/version snapshot; `ReviewDraftConflict` means preserve draft and do not silently rebase. UI must retain the original snapshot, not pass a newly fetched call to the builder. Server still enforces optimistic concurrency.
- For actual user interactions in 2C, use `patchDraftUtterance(snapshot, draft, id, patch)` (fresh corrected decisions must include emotion). A text edit invalidates earlier draft verdicts; a subsequent explicit same-label confirm/correct is serialized even when equal to the saved verdict. Do not copy saved verdicts into an edit patch. `patchDraftAssessments` records intentional same-value reassessment after evidence changes; editing text/speaker resets OP/EMO until reassessed. `getDraftPendingResolutionIds`/`previewDraftUtterances` derive preview from the outgoing patch, preserving raw model predictions. Preview does not recalculate moments or model aggregates. Save role edits and reload affected moments before rating potentially invalidated moments. The backend remains authoritative for validation; handle 400 and 409 without losing draft.
- Moment note absent means preserve; explicit empty note clears. Reject unknown patch IDs rather than silently omit. Effective no-op patch is clean. Dirty draft must be protected before route changes, reload or role swap.
- Keep Vite /api proxy on 127.0.0.1:3001. Defer vendor manualChunks until lazy route setup and actual bundle inspection; forcing groups now can introduce circular chunk dependencies. Keep both legacy mock modules and their types until page migration ends; no fallback to mock on API failure.

## Files

- vite.config.ts
- vitest.config.ts
- src/types/api.ts
- src/lib/api.ts
- src/lib/contract.ts
- src/lib/__tests__/phase2a.test.ts (19 tests)

## Verification performed in sandbox

- Node 22.16.0: 19/19 test assertions passed using the same test source, compiled and run with Node's built-in test runner in place of the Vitest runner. Native Fetch/Response/FormData/AbortSignal and node:assert/strict; no simulated assertion implementation. Fetch is stubbed for HTTP client unit tests, not a live browser or real API request.
- Focused TypeScript 5.8.3 strict checks passed under ES2022 and the original frontend ES2020/bundler options, with a test-runner declaration mapping; not a full React/Vite compilation.
- 36 final/pending states and 6480 conflict-state combinations agree with Phase 1 backend pure domain helpers. One draft -> applyReview -> SQLite case passed using the Phase 1 compiled backend and existing SQLite compatibility harness (not real better-sqlite3 or Express).
- npm registry DNS inaccessible. Full Vitest / Vite build not run in sandbox; no compatibility shims included in this ZIP. No live full-stack smoke test or push performed.

## Apply on Windows

On a clean worktree containing the verified Phase 1 checkpoint, extract this ZIP at repo root. Review git diff; keep existing legacy types/utils/mock files. Run:

```
npm run typecheck:server
npm test
npm run build
```

Expected full Vitest count on the same baseline: 89 previous + 19 new = 108 tests. The 16 previously verified Python tests are unchanged; do not count them as newly executed. A pre-existing chunk warning is not a failure; optimize after 2A-2 lazy routing and final analytics integration. Phase 2A-2 must integrate the actual API helpers and shell without breaking the remaining legacy pages, and must not claim those pages already display live API data.
