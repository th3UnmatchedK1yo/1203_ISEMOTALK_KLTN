# ISEmoTalk - Phase 1A + Phase 1B integrated audit package

Base: origin/main cbc8714. Target branch: feat/ra-alser-web-phase1a.
This cumulative overlay contains the exact Phase 1A archive contents plus the latest audited backend TypeScript sources/tests and previous audit READMEs. It does not contain node_modules, compatibility shims, SQLite data, uploads, secrets, or research artifacts. The existing package.json, server tests/helpers.ts and pre-existing tests stay in the repository.

## Phase 1B-2B Part 2

- API routes, review conflicts, audit log endpoints, evidence JSON and NDJSON feedback, filter bindings; separate multipart fields for upload vs import; cap data parsing at 16 MiB; clean temp files on success/failure. Audio directories are created exclusively, so an old orphan is not overwritten. Failed DB transaction removes only its newly created directory. Cleanup after a committed transaction does not delete committed audio.
- Block deleting queued/processing calls; serve only real regular audio files contained inside the uploads root; cleanup only the owned call directory. DB and disk are not a distributed transaction: process crashes can leave orphan files, and failed disk cleanup is logged rather than claiming rollback of committed data.
- Results-import with attached audio in multipart/remote mode probes locally using FFprobe and FFmpeg, not a remote path endpoint. Requires both executables on the Express host PATH. No SER/ASR rerun. Local probe uses WAV/MP3/MOV demuxer whitelist, file/pipe protocols, subprocess deadlines and bounded output. Waveform uses 400 Hz PCM downsampling and 400 bins. Only WAV was exercised in this environment; verify MP3/M4A and Windows PATH in local acceptance tests. Hardening, rate limiting, authentication, filesystem reconciliation and production media isolation remain Phase 4.
- Transcript-only import preserves validated caller-supplied ASR confidence, but drops imported model claims. Caller-provided confidence is not independently authenticated; do not treat it as research calibration evidence.
- Seed fixtures use reserved DEMO-xxxx IDs and clearly synthetic identities/tones. Stereo files have actual two-channel headers and interleaved PCM (agent left, customer right); failure fixture has a playable synthetic audio file. Seed reset only removes newly reserved mock fixtures, never arbitrary mock user uploads; older CALL-* seeds cannot be identified safely and are left untouched. Seed-generated review actions are logged via applyReview, marked simulated, and excluded from feedback JSONL. DEMO-* retry stays mock provenance. Run seed only against a dedicated development DB, not concurrently with the live server.
- Audio-only complete fixture follows Phase 1A: conflictAlert=false, JSD and lexical=null, beta=0. Incomplete and legacy records retain null. Forced conformal sets and demo reliability are scenario fixtures, NOT outputs of frozen RA-ALSER calibration (in particular an empty set is staged, not a claim about mock qhat=0.78).
- Imported result copies remain provenance=imported and do not restore human verdicts. All fixtures are synthetic. No VISEC TEST access, model freeze, paid service, commit, push or public deployment.

## Files changed in the final increment

app.ts, seed.ts, pipeline.ts, importers.ts, reports.ts; added storage.ts, local-probe.ts, phase1b2b_part2_core.test.ts and phase1b2.test.ts. Prior phase files and tests are included unchanged unless specifically patched. The Phase 1A Python files are unchanged.

## Verification performed in sandbox

Node 22.16.0, TypeScript 5.8.3. 51 focused backend cases: 50 passed, 0 failed, 1 skipped (real Zod schema test). 7/7 new core tests passed. Tests used Node SQLite/CSV compatibility shims and Node test runner; these are not shipped. Focused strict compilation of core sources/tests (including seed, local probe and storage) with declaration stubs passed. All TypeScript files syntax-transpiled. Actual FFprobe/FFmpeg exercised on a generated WAV; verified no remote inference call during result import. 8 Express/Supertest integration cases supplied, NOT executed in sandbox because npm registry DNS resolution failed and packages are unavailable. Full repository typecheck, real Vitest/Express/better-sqlite3/Zod, build and end-to-end local mock testing are pending. Earlier Windows evidence: Phase 1A 16/16, Phase 1B-1 13/13. Do not count the sandbox tests as native local passes.

## Local verification (PowerShell, repo root)

1. Stop running development processes, check git status, back up any independent local changes. Expand the cumulative zip into the repository root on feat/ra-alser-web-phase1a. The archive intentionally overwrites prior audited sources; it does not overwrite databases or audio.
2. Use Node 22 and existing installed npm dependencies. Check `ffmpeg -version` and `ffprobe -version` on PATH. Set `INFERENCE_TRANSPORT=legacy` for the default FakeInference tests (explicit multipart cases override it). Run `npm run typecheck:server`, `npm test`, `npm run build`.
3. In inference, run `.\.venv\Scripts\python.exe -m pytest -q tests/test_phase1a.py` in mock mode. The supplied targeted backend tests total 59 cases (51 focused + 8 integration); 16 Python + 59 backend = 75 targeted cases if all pass, in addition to existing repo tests. Full `npm test` includes existing suites, so do not assume its count is exactly 59.
4. Use a separate new ISEMO_DATA_DIR for end-to-end demo. Do not seed/reset live data. Validate list/detail/audio/range/review/conflict/abstain/export/retry on an actual FastAPI mock worker, then commit only relevant source/test/README files. Do not add db-check-result.json.

## Next phase

Phase 2 frontend must consume nullable riskScore/negativeRatio, show model evidence vs human verdict, present abstain and conflict independently, include original/current text, review 409 errors and versioned speaker swap, and distinguish QA-confirmation from label match. Model accuracy/coverage claims require separate frozen research evaluation. Authenticated reviewer identity, protected audio/export, verified dataset license/consent, retention and upload hardening remain blockers before public deployment.
