# ISEmoTalk Phase 1B-2B — Part 1 (audited)

## Scope and installation

Based on the supplied audited Phase 1B-1 and Phase 1B-2A ZIPs. Overlay on `feat/ra-alser-web-phase1a` only after applying both previous packages. Includes `server/src/importers.ts`, `server/src/reports.ts`, a narrowly scoped `server/src/repo.ts` patch, and `server/tests/phase1b2b_part1.test.ts`. No production DB migration, Git push, real GPU inference, model freeze, research repository change, or deployment was performed. Part 2 (app/seed/integration tests) is still required.

Run from the repo root:

```powershell
npm test -- server/tests/phase1b1.test.ts server/tests/phase1b2a.test.ts server/tests/phase1b2b_part1.test.ts
```

Expected on the real repo: 44 Vitest cases. The earlier 16 pytest cases are independent; rerun them in the final full-system check. Do not assume a local pass before seeing the actual output. Do not start the app against a working database yet.

## Importer and evidence

- Strictly validate JSON roots/rows, timestamp and numeric types, duplicate CSV headers, and four-class probability vector normalization, argmax and confidence consistency. Invalid records raise ImportError, not partial success. Confidence is derived only from a provided probability vector; legacy label-only records without confidence are rejected rather than assigned 100% confidence. Explicit percentages (including 0.5%) are supported. Preserve legacy confidence supplied as 0..1 or 0..100.
- Preserve null, false, zero, empty conformal sets, and original text/speaker. Reject contradictory AUTO_ACCEPT, invalid metadataStatus, duplicate conformal labels and inconsistent audio-only data. Preserve incomplete ABSTAIN (including MODEL_METADATA_UNAVAILABLE if the current worker emitted an empty set together with missing metadata). Do not recompute research JSD/calibration or infer unknown label order from raw arrays.
- Transcript-only import deliberately ignores model predictions and accepts explicit timed empty text; audio validity and inference are the pipeline's responsibility. No VAD was added.
- `exportCallEvidenceJson(callDetail)` is the canonical evidence export helper, not yet wired into an HTTP route. It preserves named probabilities, current/original text/speaker and selective metadata. Imported copies get new IDs and provenance `imported` via the app route. No old human verdict, review status, or audit identity is restored as trusted evidence. This is an evidence interchange format, not a full database backup.
- `repo.NewUtterance` adds optional originalText/originalSpeaker; explicit null remains null. `repo.CallListItem.negativeRatio` now returns null when dominant emotion is unavailable. The existing internal numeric SQLite/domain ratio is retained for compatibility; frontend must render N/A for null.
- CSV is a report (formula escaping, blank nulls); JSON is the lossless canonical evidence format. CSV reports now include all probability vectors, original speaker, full precision timing/scalars, and confidence in [0,1]. Old CSV files with bare values <=1 that were intended as percentages are intrinsically ambiguous; use an explicit percent suffix or JSON. Reject multi-call CSV as a single call. Do not strip the formula-escaping apostrophe automatically from imported text.

## Analytics

- `selective.decisionKnown = autoAccept + abstain`; `decisionUnknown` tracks legacy/unspecified predictions. Abstain and accept rates divide by decisionKnown; null if no decisions.
- `modelCustomerEmotion`: original-role model distribution excluding abstentions (includes legacy predictions, which are separately tracked as decisionUnknown). `customerEmotion`: accepted/legacy model or human-resolved final label; excludes unresolved abstentions and edited input without a new verdict. `humanCustomerEmotion`: only actual reviewed final labels. None are ground-truth benchmark results.
- `finalCustomerNegativeRatio`: utterance-count based on usable final customer labels, null if no usable labels. Per-call negativeRatio remains model-only duration-weighted. Do not compare them as identical statistics.
- `modelQuality.agreementRate` kept for backward compatibility; equals `confirmationRate` (review action ratio). `labelMatchRate` compares QA label and original top-1 only for reviewed, unedited text; this is not unbiased model accuracy. Same-label corrected abstentions count as a label match, not as a label transition. Report the denominator and selection bias.
- `modality` separates assessed/unknown, JSD-assessed/legacy-assessed, and JSD threshold conflicts. Uses `hasModalConflict` to match domain. Never equate the legacy heuristic with JSD research conflict rate.
- Dashboard attention uses the same unresolved-abstain/unresolved-edited/high-priority logic as repo; `attentionTotal` is the full count and `attention` is a top-eight preview. Legacy inconsistent reviewed calls count as in progress in analytics. Audit summaries obey provenance/date filters and omit before/after payloads; full call audit remains in call detail.
- Analytics date filters and 14-day chart buckets use UTC, with chart ending on `to` or today. Public UI should state this or consistently choose a business timezone later.
- Feedback JSONL only exports rows with an actual human verdict, preserves original/current evidence, and labels records `annotation_type: reviewer_feedback`. It is not a gold test set or automatically suitable training data. Select provenance explicitly for research; default dashboard/exports may mix mock/real/imported for demo.

## Part 2 integration requirements

1. Bind `/api/calls/:id/export.json` to `exportCallEvidenceJson(c)`; keep imported provenance `imported` regardless of source claim. New IDs and fresh review are intentional. Add endpoint tests for round-trip of v2, audio-only and edited evidence.
2. Bind `exportFeedbackJsonl` through an explicit download endpoint and provenance filter, not a public unauthenticated endpoint in production. Add authenticated reviewer identity and data access controls in Phase 4. Public dataset licenses and privacy review are not verified in this package.
3. Bind `SwapSpeakersBody` and `HttpError.extra`, all repo list filters, and check review completion/resume. Keep old API behavior where safe. The app layer must ensure upload/import DB transaction and disk cleanup on error.
4. Frontend: render nullable negativeRatio/riskScore, known-vs-unknown decisions, separate original model / hybrid final / human-only labels; display confirmation rate as confirmation actions, not accuracy. Show attentionTotal, per-item original transcript and edited indicator. CSV confidence unit is [0,1]. Do not use QA feedback as ground truth or research freeze criteria.
5. Run full `npm run typecheck:server`, `npm test`, build, and end-to-end mock test after Part 2. Keep VISEC TEST locked.

## Verification actually executed

- Strict TypeScript compile for audited core/repo/review/importers/reports and three regression suites: PASS with local dependency declarations (not full project typecheck).
- New suite: 15/15 PASS in Node 22.16.0 harness.
- Combined 1B-1 + 1B-2A + 1B-2B Part 1: 43 PASS, 0 FAIL, 1 SKIP out of 44 cases. The skipped case is the real Zod schema validation; the harness uses Node's SQLite through a better-sqlite3 compatibility shim, Python standard CSV through csv-parse/stringify compatibility shims, and Node test runner through a Vitest shim. No shims are shipped in the ZIP. These results do not replace local tests against the real npm dependencies.
