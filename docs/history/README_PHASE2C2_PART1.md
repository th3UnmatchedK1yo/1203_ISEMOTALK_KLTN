# ISEmoTalk — Package 2C-2 Part 1 (audited)

Patch-only over audited Phase 2C-1. Adds `StudioTranscriptList.tsx`, `EvidenceInspector.tsx`, `studioEvidence.ts`, 18 focused tests and 5 native React static-rendering tests. No change to backend, inference, AppShell, routes, existing pages, shared review helpers, or dependencies. Components are deliberately not mounted until 2C-3. Do not overwrite these components with the original Gemini versions.

## Audit changes

- Review decisions are explicit actions. Same label on unchanged non-ABSTAIN is `confirmed`; a different label, ABSTAIN or edited input uses `corrected` with the explicit emotion. Actual draft edits relative to the pinned snapshot are considered, including historical rows whose original text is unavailable. No artificial `emotion` on confirmation; all actions feed the audited `patchDraftUtterance` path. Original model distributions and decision are never mutated.
- Raw note is controlled by the parent. `previewDraftUtterances` projects the trimmed request body, so it MUST NOT be used as the live textarea value. Otherwise a trailing space disappears on every change. `getStudioNoteInput(selected, draft)` preserves the raw note until normal request serialization.
- A staged inline text/speaker edit is separately controlled by the parent. No automatic application per keystroke. An editor validates its utterance ID and base text/speaker before producing a patch; text length and empty-text/no-audio rule mirror the server, including restoring a draft change on an originally empty turn. A failed patch retains the editor. Draft mutation callbacks must be synchronous or throw on rejection; do not silently reject a patch and let the editor close.
- One editor at a time. Filter changes, playback, and manual selection do not discard it. Fifty rows per page, with at most one additional pinned editing row when outside the current page/filter; hidden or missing editor/selection clearly indicated. Selection moves to its containing page (not an unbounded prefix of the list); the parent can use `[data-utterance-id]` to scroll after a 409 target is rendered. Explicit evidence button is keyboard accessible; filter buttons use `aria-pressed` rather than an incomplete ARIA tabs implementation.
- Select, seek and editing are independent. Clicking a transcript card selects only; clicking a timestamp requests one seek. No autoplay on normal selection. No-audio actions navigate the transcript time, rather than pretending to play an audio file. Keep playback-active IDs distinct from the manually selected ID.
- Exact probability heights from complete 4-label valid vectors; no fake bars for legacy top1-only or malformed vectors, no invented minimum height. Presentation validation checks finite [0,1] values, exact labels, sum tolerance 0.001 and top1/confidence consistency. Preserves valid tiny/zero probabilities. Missing metrics and invalid values use N/A; null LAC remains distinct from empty set. No unknown gate rendered as zero bar. Beta is a logit mixing weight, not emotion contribution or correctness probability. JSD basis and stored flag separately displayed; a stored flag does not assert crossing a JSD threshold. Low ASR remains a UI heuristic, not calibrated correctness. Missing lexical prediction is not inferred from the edited transcript.
- Labels preserve historical ABSTAIN even after QA resolution, original text (including empty), original speaker, metadata and provenance. A saved/edited model input warning is separate from the human verdict. No claim of real RA-ALSER checkpoint verification from metadata/provenance.

## Required 2C-3 integration

Keep call snapshot and review draft pinned together by callId/baseVersion. Do not feed refreshed server data into a dirty draft; preserve both draft and staged edit on version conflict. Parent owns all state below (per call snapshot):

```tsx
const [inlineEdit, setInlineEdit] = useState<StudioInlineEdit | null>(null)
// projected = previewDraftUtterances(snapshot, draft)
// selected = projected.find(u => u.id === selectedId) ?? null
// snapshotSelected = snapshot.utterances.find(u => u.id === selectedId) ?? null

<StudioTranscriptList
  utterances={projected}
  originalUtterances={snapshot.utterances}
  hasAudio={snapshot.hasAudio}
  selectedUtteranceId={selectedId}
  activeUtteranceIds={activeIds}
  unresolvedIds={unresolvedIds}
  filter={filter}
  inlineEdit={inlineEdit}
  onInlineEditChange={setInlineEdit}
  onFilterChange={setFilter}
  onSelectUtterance={setSelectedId}
  onSeekUtterance={seekUtterance}
  onPatchUtterance={patchUtterance}
  disabled={reviewLocked}
/>

<EvidenceInspector
  utterance={selected}
  snapshotUtterance={snapshotSelected}
  provenance={snapshot.provenance}
  noteInput={getStudioNoteInput(selected, draft)}
  hasAudio={snapshot.hasAudio}
  onPatchUtterance={patchUtterance}
  onSeekUtterance={seekUtterance}
  disabled={reviewLocked || inlineEdit !== null}
/>
```

- Import `StudioInlineEdit`, `hasInlineEditChanges`, `getStudioNoteInput` from `@/lib/studioEvidence`. `buildEmotionVerdictPatch` is re-exported by EvidenceInspector for compatibility, with optional third argument for actual draft-vs-snapshot text edit. No duplicate review business rules in 2C-3. Only render mutable controls for ready calls. Keep the editor writable unless reviewLocked; do not set transcript disabled just because an editor exists. Disable review saving/completion/global role swap/refresh-discard/other draft reset while an inline editor is open, or ask for an explicit apply/cancel. Include `hasInlineEditChanges(inlineEdit)` in navigation/unsaved-change protections. Never clear editor or draft silently on query refresh, route change, or 409. On confirmed discard/call switch clear both. Provide real error reporting if parent rejects a patch. The optional per-utterance undo must properly remove freshVerdicts and account for evidence-change assessment resets; do not implement as a fake model rerun.
- Use `getDraftPendingResolutionIds` and server 409 IDs for backend completion eligibility; clear stale unresolved highlights when fixed. Historical DB rows with originalText=null cannot prove textEdited via current backend; the components warn on actual draft-vs-snapshot edit, but do not change backend pending semantics. A fresh human label is encouraged for such rows; if adding a stricter product-only guard, label it as separate UI policy, not server validation.
- `onSelectUtterance` only changes selection. `seekUtterance` creates a single 2C-1 `StudioSeekRequest {callId,time,seq,autoPlay}` and uses `autoPlay:false` when no audio. Pass shared authoritative duration. Use existing `getPreviewVerdict`, `getPreviewConflictKind`, `classifyMetadataKind`, `filterStudioUtterances` and draft helpers.
- Parent must reconcile moment reviews with backend role-change invalidation. Do not combine stale moment IDs with a role-edit submission without handling potential 400/409. Keep original model summary and moments clearly separated from draft assessments. 2C-2 Part 2 should not overwrite these five source/test files or redefine helper APIs.

## Verification and local acceptance

- 18 new focused tests PASS; combined 94/94 focused frontend tests PASS using Node v22.16.0 and a Vitest-to-node:test compatibility shim. Actual TypeScript strict/noUnusedLocals/noUnusedParameters checks of focused pure code and TSX via local declaration shims passed. All five new TS/TSX files transpile. No shims are shipped.
- 5 additional native React static-render tests are supplied, **not executed** in sandbox (React and repo dependencies unavailable). They test escaped text, raw note whitespace, exact probability heights, legacy/invalid vectors, resolved ABSTAIN and a bounded pinned editor. No browser or actual Vite build verification claimed. No new package dependencies are required.
- Expected local Vitest total: 192 (169 after 2C-1 + 18 focused + 5 native React rendering). Run the existing suite with local/default inference transport; clear a leftover multipart environment variable and ensure a local inference URL. Full Vite build still required. No GPU or worker startup required. These components remain unmounted until 2C-3, so browser does not show new studio yet. Do not reset database.
