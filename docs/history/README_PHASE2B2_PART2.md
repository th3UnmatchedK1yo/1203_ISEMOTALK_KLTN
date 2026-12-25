# ISEmoTalk — Phase 2B-2 Part 2 (audited implementation)

## Apply only after Phase 1B integrated, Phase 2A integrated, Phase 2B-1 and Phase 2B-2 Part 1

This is a patch, not a complete repository. It assumes the 137 Vitest tests previously passed on Windows. It changes only three page/route files and adds one helper and one test file. Do not reapply obsolete Phase 1B2B Part 1. No dependency, AppShell, server, inference, database or audio files are changed. Keep legacy mockData and legacy UI types until Phase 2D. Never overwrite research artifacts or deploy infrastructure with this patch.

## Implemented

- CallPreviewPage: use pendingCount in the Contract v2 summary under “Cần QA xử lý (ABSTAIN / đã sửa)”. Preserve the exact DEMO ID regex and existing preview behavior. Show N/A until ready.
- CallsPage: replace the legacy mock list with API/SQLite data. Use one shared UploadModalProvider; consume createdCallId, reset filters, page, and search, display accepted call ID with detail link, replace history state with null. No mock fallback on errors.
- All five global KPI counts are authoritative backend counts, not page-derived metrics. Filtered total is separate. Support all 5 preset tabs, search, priority/status/OP/EMO/provenance/source/review filters, 11 backend sort keys, direction and page size. “Chưa duyệt” specifically means unreviewed (not in_progress); ABSTAIN and conflict tabs include historical resolved events. Negative ratio/risk/dominant emotion preserve null; no fabricated channel counts or per-utterance arc. Note backend sorts negative_ratio as stored, even for null display; UI does not reinterpret SQL ordering.
- Validate actual list shape and pagination/IDs before rendering. Distinguish empty list, loading, invalid JSON (including wrong proxy), invalid DTO, and server failure. No stale rows on query failure; manual refresh. Poll only while queued/processing and no error; no background/focus/reconnect readiness requests. Correct out-of-range page after deletion/filter changes.
- Retry only failed calls and delete only ready/failed. Confirm both actions, synchronous shared lock, check current list row before submit, no auto mutation retry or offline replay. Backend remains authoritative for races. Validate retry response ID and DELETE acknowledgement; invalidate calls, analytics and exact detail query after success or failure. Ambiguous network/408/5xx/invalid success outcomes tell reviewer to inspect refreshed queue before another explicit confirmation. No server-side idempotency guarantee. Disk removal on delete is backend best-effort. Dialog focus restored where possible.
- Remove the two legacy list wrappers only; keep Analytics legacy banner and one modal provider. CallPreview remains read-only until 2C.

## Verification performed in sandbox

- 14 new focused tests + 44 existing focused tests = 58/58 pass using native Node 22 test runner and a thin Vitest export shim, with real Response/AbortSignal and mocked fetch.
- Strict ES2020 TypeScript helper/test checks pass. CallsPage and CallPreviewPage pass a focused strict/noUnusedLocals/noUnusedParameters check using temporary typed declarations for React/TanStack/router/UI dependencies. 18 audited TS/TSX files transpile without errors. This is not a full React typecheck or Vite build.
- Actual backend repo.listCalls and seedDemo were run against native node:sqlite with a better-sqlite3 compatibility adapter (including savepoints) and schema-construction-only Zod stub. 51 actual SQL responses passed frontend validation and checks, with 12 DEMO fixtures plus one queued record, all 11 sorts both ways, filters, literal search, global counts, all-ABSTAIN nullable model metrics, pagination, next ID, and polling. This is not Express/Supertest integration or Zod validation. No shims included in delivered patch.
- Prior Windows log: 137/137 native Vitest tests passed; server typecheck passed; full build failed only on unused pendingCount. The current patch fixes this source issue. Native full Vitest, actual React typecheck, Vite build, router/DOM interaction, and live HTTP/browser smoke remain to be verified after applying this patch. npm registry DNS is unavailable in sandbox (EAI_AGAIN); cannot claim full repo PASS. Python suite 16/16 previously passed and is unchanged, not rerun for this patch.
- Expected local count: 151 Vitest tests (89 backend + 62 frontend; 137 existing + 14 new). With 16 previously passing Python tests, total is 167 if all local tests pass.

## Windows PowerShell acceptance

Stop any old `npm run dev` processes with Ctrl+C in their terminals before applying. Run from repo root:

```powershell
cd C:\Users\Legion\Documents\1203_KLTN
$zip = "$HOME\Downloads\ISEmoTalk_Phase2B2_Part2_audited.zip"
if (!(Test-Path $zip)) { throw "ZIP NOT FOUND" }
Expand-Archive -Path $zip -DestinationPath "." -Force
npm run typecheck:server
if ($LASTEXITCODE -ne 0) { throw "SERVER TYPECHECK FAILED" }
npm test -- --reporter=dot
if ($LASTEXITCODE -ne 0) { throw "TEST FAILED" }
npm run build
if ($LASTEXITCODE -ne 0) { throw "BUILD FAILED" }
```

For a fresh, isolated demo, set all env vars in the same PowerShell used to seed and run. No --reset; don't modify the original data dir.

```powershell
$env:ISEMO_DATA_DIR = Join-Path $PWD.Path ("server\data-phase2b-smoke-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
$env:ISEMO_UPLOADS_DIR = Join-Path $env:ISEMO_DATA_DIR "uploads"
$env:HOST = "127.0.0.1"
$env:PORT = "3001"
$env:ISEMO_MODE = "mock"
$env:ISEMO_ASR = "mock"
$env:ISEMO_DIARIZATION = "mock"
$env:ISEMO_SER = "mock"
$env:ISEMO_ALLOW_PATH_ENDPOINTS = "0"
$env:ISEMO_API_KEY = "devkey"
$env:INFERENCE_TRANSPORT = "multipart"
$env:INFERENCE_BASE_URL = "http://127.0.0.1:8001"
$env:INFERENCE_API_KEY = "devkey"
npm run seed:demo
if ($LASTEXITCODE -ne 0) { throw "SEED FAILED" }
npm run dev
```

In another PowerShell, check Express and Vite proxy separately. Use the actual Vite port printed by `npm run dev` if 5173 is occupied.

```powershell
curl.exe -i --max-time 5 "http://127.0.0.1:3001/api/calls?pageSize=1"
curl.exe -i --max-time 5 "http://localhost:5173/api/calls?pageSize=1"
```

Both must return JSON (HTTP 200, content-type application/json). If direct API fails, inspect Express startup; if only proxy returns HTML, restart Vite and check vite.config.ts `/api` proxy to `http://127.0.0.1:3001`. Do not treat invalid JSON as a model issue. Navigate to `/calls`, not the old mock ID CALL-2024-0847.

## Browser acceptance (before 2C)

1. Initial queue shows 12 DEMO records from fresh seed, global KPI independent of filtered totals, no legacy banner on list. Analytics remains legacy-labeled. No auto system-status/warmup traffic. Click real row; missing ID returns actual 404 rather than unrelated mock call.
2. DEMO-0002 (all customer turns abstain): null dominant emotion and negative ratio display N/A; attention filter includes it. DEMO-0001 shows pending QA count in detail. Actual native audio controls play the synthetic fixture; the provenance label distinguishes fixture audio from mock analysis of user audio.
3. Exercise all filters, sort, search literal %, pagination, empty state, reload. Delete only a disposable ready/failed fixture in isolated DB, confirm and verify last-page correction. Retry failed fixture, verify status and poll stop at ready/failed. Check actions when another client changes status.
4. Upload an allowed non-sensitive test WAV (or import canonical JSON). Verify confirmation banner shows actual server ID, reset of filters/page and no history-state replay on refresh. Open new call detail. Watch queued/processing progress; list polling stops when no active calls remain. Verify only explicit requests activate worker. Do not upload sensitive real recordings for public demo.
5. Simulate API offline and invalid proxy in dev tools: show error and stop polling; restore API and manually reload. Browser/mobile focus and dialog behavior require real runtime testing.

Do not proceed to Phase 2C until native tests/build and the relevant browser smoke checks are confirmed.
