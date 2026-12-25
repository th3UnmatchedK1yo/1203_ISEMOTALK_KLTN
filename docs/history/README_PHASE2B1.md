# ISEmoTalk Phase 2B-1 - audited creation modal and queue foundation

Apply on top of **ISEmoTalk_Phase2A_integrated_audited.zip** after Phase 2A local acceptance. This archive adds five source/test files and this README. It does not modify backend, inference, existing routes, or legacy mock pages. The modal/provider are intentionally not mounted until 2B-2.

## Changes and boundaries

- Queue filter helpers include OP, EMO, status and source; clamp pagination to integer values; the `unreviewed` preset wins over the explicit review filter. Polling uses global processing count even on a filtered empty page, stops when idle or on a query error. 2B-2 should pass `query.state.status === 'error'` to `getCallsPollingInterval(query.state.data, ...)`, disable background polling, and show a manual refresh control.
- Audio limit is the Phase 1 default 300 MiB, not an advertised runtime guarantee. The server may set a lower cap. Both transcript and results files are capped at 16 MiB. Extensions and sizes are only client-side checks, not file-content verification.
- Creation uses a single discriminated mutation with an argument-safe wrapper, `retry: false`, `networkMode: 'always'`, synchronous guard and disabled tabs/fields/dismissal during the request. No automatic worker check/warmup. Guard does not guarantee server-side idempotency across reloads/tabs.
- Tab switching clears selected files because Radix unmounts inactive inputs; closing clears all form data. Metadata inputs are bounded to backend limits. Stereo selection is conditional on actual audio, not a claim of detecting channels in the browser. The server determines channels. Native file input only (no drag-and-drop or byte-level upload progress yet).
- A network error, 5xx, 408, malformed success or missing ID is treated as uncertain creation. The modal asks the user to close and check the live queue before resubmitting. A normal validation rejection can be corrected. The backend has no idempotency key, so users must not blindly retry ambiguous requests. A pending POST is not automatically canceled by dismissing the modal.
- Invalidate `['calls']` and `['analytics']` after creation or ambiguous result. Provider uses a single modal instance, restores focus when possible, navigates to `/calls` with `location.state.createdCallId` on confirmed success. In 2B-2 reset queue filters/page when a new call is created, surface the actual ID/notice and handle browser navigation from mobile drawer safely. In 2C guard navigation away from unsaved drafts before opening a creation modal.
- The remaining legacy routes must stay clearly labeled. Never open unrelated mock call detail for real call IDs. Replace `/calls/:callId` with API-backed transitional preview in 2B-2.

## Verification performed in sandbox

- 14/14 pure queue/file/creation cases pass using Node 22.16 native test runner, Fetch/Response/File/FormData, stubbed HTTP responses and minimal Vitest runner alias.
- Focused strict TypeScript compile passes with Node type declarations and Vitest declaration shim.
- Both TSX files and TanStack test transpile successfully. This is syntax verification, not full React component type checking or browser testing.
- Two real TanStack MutationObserver tests supplied, not executed in sandbox (npm dependencies unavailable). No real upload, backend runtime, browser, GPU, or production build was executed here.

## Windows local acceptance

From repo root after applying audited 2A and passing its 112 Vitest tests:

```
npm test -- src/lib/__tests__/phase2b.test.ts src/lib/__tests__/phase2b_mutation.test.ts
npm run typecheck:server
npm test
npm run build
```

Expected 16 new Vitest cases (14 + 2); 128 total if the exact 112-test 2A baseline is installed. No new npm dependencies. Do not reset the real database or commit db-check-result.json. Do not expose an upload button until 2B-2 mounts the provider and live routes. Browser checks for actual upload/import, tab/file reset, double-submit, ambiguous error, keyboard focus, filters and progress polling are pending until 2B-2.
