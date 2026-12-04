# Phase 2A integrated - audited frontend foundation and Studio shell

This ZIP is cumulative for 2A-1 and 2A-2. Extract at the repository root on the feature branch after saving any independent edits. It does not contain or change server/, inference/, database, dependencies, mockData, legacy types or utils.

## Audit decisions

- Five Shell & Entry source files were supplied. index.html was reconstructed from the original base repository HTML, with lang=vi, a new title and no default Vite favicon.
- Gemini's call to summarizeSystemStatus(data, object) did not match the audited 2A-1 signature (data, isError, isFetching). Fixed at the call site. The helper prioritizes checking over a cached error/success, never representing stale readiness as the result of an in-flight check.
- Shared manualSystemStatusQueryOptions in src/lib/api.ts explicitly disables mounting, focus, reconnect, interval and retry requests. networkMode='always' makes a manual offline click attempt immediately rather than queue until reconnect. Manual refetch uses cancelRefetch:false to coalesce concurrent clicks. No calls to warmup in the shell. Display last completion timestamp from query data/error timestamps and identify status as a snapshot, not live worker readiness. A manual check CAN wake a remote GPU worker. No browser-side API key.
- Radix dialog mobile drawer provides keyboard focus containment, scroll lock, Escape/outside click closing and focus restoration. On desktop breakpoint the drawer closes, so a hidden modal cannot trap focus. Added skip navigation and current-route accessibility semantics. No new libraries.
- General dialog primitive gets bounded scrolling and explicit close button type. Route boundary shows a generic error with reload action; logs detail to dev console. Lazy routes use existing named exports. Keep all legacy banners until their corresponding live screens migrate. Preserve existing blue/red legacy emotion colors.
- Vite dev proxy remains /api -> 127.0.0.1:3001. No forced vendor chunks yet. Production needs same-origin proxy from deployment, not Vite dev server.

## Verification in sandbox

- 21/21 foundation tests passed via native Node test runner, including two new status checks. Focused strict TypeScript with ES2020 DOM settings passed for API types, contract, API and foundation tests (Vitest type alias to node:test). Four TSX files and two config files transpiled successfully with TypeScript; this is syntax/transpile verification, not full React dependency typechecking.
- Two actual TanStack QueryObserver lifecycle tests in phase2a_shell.test.ts are supplied for local execution: subscription/focus/reconnect/invalidation/remount, and concurrent clicks/offline behavior. NOT executed in sandbox; registry DNS unavailable, real React/Vite/TanStack/Radix packages absent. Browser/visual QA and production chunk sizes not verified. No backend or research changes. Prior Windows 89 backend and 16 Python tests remain the known checkpoint, not a new run.

## Windows acceptance (repository root)

```powershell
npm run typecheck:server
if ($LASTEXITCODE -ne 0) { throw 'SERVER TYPECHECK FAILED' }
npm test
if ($LASTEXITCODE -ne 0) { throw 'TEST FAILED' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'BUILD FAILED' }
Get-ChildItem .\dist\assets\*.js | Select-Object Name,@{Name='KiB';Expression={[math]::Round($_.Length / 1KB, 1)}} | Sort-Object KiB -Descending
```
Expected 112 Vitest tests: 89 backend + 21 foundation + 2 real observer. Do not claim completion before local results. Browser smoke: run npm run dev:web, open /calls with Network tab and no backend running. No status or warmup calls on initial load, route change, focus or reconnect. Click manual check once -> 1 /api/system/status browser request, checking then offline; repeat with local mock backend if available. On mobile viewport open drawer, Tab/Shift+Tab stay within, Esc or outside closes, focus returns to menu, and resizing to desktop removes scroll lock. Verify all 3 named legacy routes with demo warning, no global upload button, no crashes. Confirm lazy chunks exist; record all JS sizes (not just entry). Browser smoke remains pending.

## Next package (2B)

- Keep contract and backend fixed. Reuse useQuery with actual list DTO, never auto-wake worker from upload modal. Don't present old mock detail as a real uploaded call: gate or explicitly replace detail transition until 2C.
- Add actual upload modal and activate shell action only after implementation; preserve safe export and null semantics. List polling only while processing, independent of worker status check.
- No production deployment, real-model claims or research/test changes.
