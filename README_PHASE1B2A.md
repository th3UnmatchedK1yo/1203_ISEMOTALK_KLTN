# ISEmoTalk Phase 1B-2A (audited)

Apply on top of the **audited Phase 1A + Phase 1B-1** packages, on `feat/ra-alser-web-phase1a`. This archive replaces the three Gemini files `repo.ts`, `review.ts`, and `index.ts`, plus a small, backward-compatible patch to the previously audited `domain.ts`. Do not overwrite the other Phase 1B-1 files with Gemini's originals. The package does not implement the remaining API/report/seed/importer work (Phase 1B-2B).

## Review and persistence changes
- Full v2 metadata persistence, including raw probability distributions, `metadataStatus` and `jsdBasis`; preserve SQL NULL, false, zero, and JSON []. Legacy records retain top-1 predictions, not synthesized probabilities.
- Preserve transcribed ASR confidence when a prediction omits it; explicit null clears it. Strict prediction map key/id and affected-row checks. Repository helpers participate in the existing multipart transaction; caller owns rollback if already in a transaction.
- For incomplete v2 predictions with neither JSD nor conflict flag, agreement remains unknown; legacy top-1 fallback is only for legacy results.
- Unreviewed ABSTAIN (and edited transcript with a prediction awaiting fresh review) stays in attention even if a legacy client marked the call reviewed. Reject `complete=true` while either remains unresolved (409, `code: unresolved_review`, `utteranceIds`). Manual confirm/correct resolves the review, not the historical model decision.
- Audio-only utterances can have empty transcripts; preserve original text/speaker via `originalText` and `originalSpeaker`. A changed transcript without a fresh explicit verdict resets an old human verdict. `finalEmotion` returns null until reviewed if text was edited. Model probabilities and model-only summaries remain evidence of original inference, not re-inference of the edited text. Input edits reset human op/emo assessments unless explicitly supplied anew.
- Audit per utterance, per moment, per call, and speaker swap in one transaction. Moment updates preserve an omitted note; obsolete or semantically changed moment verdicts are invalidated and audited. Speaker swap needs a current baseVersion, reopens review, resets role-dependent human assessments, and flips agentChannel on stereo; it preserves original predictions and input evidence.
- Preserve literal LIKE search and legacy review/status sort keys; reject non-whitelisted sort/patch keys. Pass API key to inference client and await pipeline idle during shutdown.

## Verification
Local repository command (after extraction):

```powershell
npm test -- server/tests/phase1b2a.test.ts
```

16 tests expected. Sandbox actually ran 15/16 through Node 22.16's built-in SQLite, a better-sqlite3-compatible shim, Node test runner, and inert Zod schema construction; one schema test was skipped, because the real npm registry/dependencies were unavailable (DNS EAI_AGAIN). Strict TypeScript compile passed for repo/review/domain/pipeline/client/config/db/test with local declaration stubs, not full repository or real Zod declarations. Multipart and legacy pipeline integration used fake worker responses but real SQLite SQL; included fault-injected rollback and retry. Run real Vitest/better-sqlite3/Zod locally. No real GPU or public deploy was tested.

## Required Phase 1B-2B follow-up
- `app.ts`: parse SwapSpeakersBody (baseVersion now required); forward version, actor; surface `HttpError.extra` on 409. Keep old API routes compatible; bind review/filter fields, including attention, abstain, conflict, op/emo. Use validated config host/CORS, prevent unsafe upload access/deletion. `reports.ts`: use finalEmotion for human-final metrics and retain original-model metrics separately; use same attention logic. Show N/A when no usable predictions; no automatic QA violation conclusions. `seed.ts`: keep mock and imported provenance explicit. `importers.ts`: audit validation/round-trip of Contract v2 imports, which old importer currently drops. Do not fabricate legacy metadata. Audit logs contain review details (including transcript text); actor is client supplied until authentication exists, not verified identity. Logs currently cascade on call deletion; decide retention and privacy before public deployment. Review UI must show original/current transcript and indicate that predictions were not rerun; supply version on swap. Full typecheck, Vitest, build, and API/HTTP end-to-end checks after 1B-2B. Do not run the live database yet.
