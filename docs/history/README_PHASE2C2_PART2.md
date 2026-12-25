# ISEmoTalk — Package 2C-2 Part 2 (audited)

Patch-only, assumes audited 2C-1 and 2C-2 Part 1 already installed (192 Vitest tests expected before this patch). Adds three studio components, a pure helper module, 15 focused tests and 5 native React static-render tests. Components are not mounted until 2C-3. No backend, inference, existing pages, routes, previous studio files, dependency or Vite config modifications.

## Contract findings and changes

- Server `applyReview` derives moments again from the saved predictions and the current saved speaker roles, invalidates reviews whose old and new moment meaning differs, then applies submitted moment patches. An old ID can disappear (400) or survive with different meaning. UI policy: do not submit dirty moment reviews in the same request as actual utterance speaker changes. Keep both drafts, temporarily disable new moment grading, allow explicit undo/discard of moment changes or role changes, save one group, then reassess the new snapshot. This is a conservative product guard, not a new backend rule. Text-only edits do not rerun the model and need not block moment edits. Use `getMomentDraftSafety(call,draft)`, which checks the serialized effective request, not raw/no-op patches.
- Stored call metrics are not draft calculations. `derive` selects predicted customer turns when present, otherwise all predicted speakers; excludes ABSTAIN from dominant/negative ratio; weights duration by at least 0.5 seconds. `avgConfidence` averages fused top-1 confidence including ABSTAIN and is not reliability or accuracy. Current saved speaker assignments affect summary/moments. Preserve nulls and original predictions. Model moments are evidence for QA, not human conclusions or SOP violations.
- `resolveMomentDraftView` preserves true/false/null and raw note whitespace, and uses audited serialization's trim-equivalence for dirty state. All moment patches must include `relevance` (even for note-only changes). Explicit reset returns to the snapshot rather than silently discarding other edits. Render at most 20 moments per page; related utterance list abbreviated to 12 with count. No-audio seek is a timestamp navigation.
- OP and EMO remain independent human assessments; they reset through existing helpers when actual evidence changes. Actor field is self-reported, not an authenticated identity. Save draft is a server write with `complete:false`, not local storage. Ready-only write actions; inline editor, stale version, invalid snapshot/draft, saving, uncertain prior result and mixed moment/role edits block both write actions. Pending IDs block completion only. Product-only policy: block repeat completion on an already reviewed call with no new effective edits. Pending and server error ID lists are paged at 20.
- Audit API returns newest entries with a limit, not a total or server pagination. Detail includes up to 50. Endpoint allows at most 200. Show exact requested limit and number returned, warn if cap reached. Validate rows against the current call and reject duplicate IDs or malformed entries. Audit actions are mapped safely (unknown/prototype key names remain text). Preview JSON is bounded by length (up to 4000 chars), depth, per-container and traversal budgets, marks omission, and does not invoke ordinary object getters. This is a read-only, truncated preview, not a full export. Render at most 50 rows per client page (default 20). Display stale historical utterance IDs as non-clickable text. React escapes payload text. No invented draft audit entries.

## 2C-3 integration contract (mandatory)

Read README_PHASE2C1.md and README_PHASE2C2_PART1.md too. Pin call snapshot and draft together (ID/version). Keep `StudioInlineEdit` in the parent; do not overwrite it or the draft on refresh, route navigation or errors. Use `previewDraftUtterances`, `getDraftPendingResolutionIds`, `hasDirtyDraft`, `buildReviewRequestBody`, `patchDraftUtterance`, `patchDraftAssessments`. For note fields preserve raw values. Parent owns all mutation handlers, synchronous submission lock, version reconciliation and navigation guards.

```tsx
const safety = getMomentDraftSafety(snapshot, draft)
const guard = {
  callStatus: snapshot.status,
  pendingResolutionIds: getDraftPendingResolutionIds(snapshot, draft),
  hasOpenInlineEdit: inlineEdit !== null,
  isSaving,
  isDirty: hasDirtyDraft(snapshot, draft),
  alreadyReviewed: snapshot.reviewStatus === 'reviewed',
  versionConflict,
  reconciliationRequired,
  mixedMomentRoleEdits: safety.mixedMomentRoleEdits,
  disabled: reviewLocked,
}
// Recheck guard synchronously in the actual mutation handlers, not only when rendering tab buttons.
// getQaSaveBlockReason(guard) / getQaCompletionBlockReason(guard)
// buildReviewRequestBody(snapshot, draft, false) for save draft;
// buildReviewRequestBody(snapshot, draft, true) for complete.

<MomentsAndSummaryTab
  call={snapshot}
  draftMoments={draft.moments}
  hasTranscriptDraftChanges={safety.hasTranscriptDraftChanges}
  hasSpeakerDraftChanges={safety.hasSpeakerDraftChanges}
  onPatchMoment={patchMoment}
  onSeekMoment={seekMoment}
  onDiscardMomentDrafts={confirmDiscardMomentDrafts}
  disabled={reviewLocked || inlineEdit !== null}
/>
<QaVerdictTab
  call={snapshot} draft={draft} projectedUtterances={projected}
  pendingResolutionIds={guard.pendingResolutionIds} isDirty={guard.isDirty}
  hasOpenInlineEdit={guard.hasOpenInlineEdit} isSaving={isSaving}
  submitError={submitError} versionConflict={versionConflict}
  reconciliationRequired={reconciliationRequired}
  onChangeAssessments={patchAssessments} onChangeActor={setDraftActor}
  onChangeOverallNote={setDraftOverallNote} onJumpToUtterance={jumpToUtterance}
  onSaveDraft={saveDraft} onCompleteReview={completeReview}
  onRequestReloadLatest={confirmReloadLatest}
  onReconcileLatest={checkLatestWithoutDiscarding}
  disabled={reviewLocked}
/>
<AuditLogTab
  callId={snapshot.id} auditLogs={auditRows}
  requestedLimit={auditLimit} validUtteranceIds={snapshot.utterances.map(u => u.id)}
  isLoading={auditLoading} errorMessage={auditError}
  hasUnsavedDraft={guard.isDirty || hasInlineEditChanges(inlineEdit)}
  onRefresh={refreshAudit} onSelectUtterance={jumpToUtterance}
/>
```

- `patchMoment(id,patch)` must validate pinned snapshot ID, merge raw note and nullable relevance in `draft.moments`, and allow explicit return-to-original even when role changes lock other moment editing. Do not delete both groups of changes by default. `onDiscardMomentDrafts` optional; if provided, require explicit confirmation before setting moments to `{}`. Recheck `getMomentDraftSafety` in submit handler. Save one group separately, then adopt verified committed server response, reevaluate changed moments. Global swap is a separate versioned action; never send dirty drafts with it.
- Check baseVersion and actual latest server version; only adopt a validated new call snapshot after successful acknowledged write, explicit confirmed reload/discard, or verified reconciliation. `isUncertainReviewOutcome` reuses the existing transport error classifier for actual submitted requests (network, 408, 5xx, malformed success). Latch reconciliationRequired on ambiguous outcome, keep draft and inlineEdit, no automatic retries. `onReconcileLatest` checks current server version and content without discarding anything; do not blindly retry or rebase on a newer version. `onRequestReloadLatest` may discard only after explicit confirmation and successful validated fetch. Use exact backend pending IDs; a stale 409 response is not a fresh computed pending list. Refresh highlight after patches. Do not infer that all unassessed OP/EMO are backend completion blockers; backend allows unassessed. Actor-only changes don't count as persisted review changes. UI guard for repeated completion is intentional; save/complete callbacks must follow same policy.
- `getCallAuditLogs(callId, limit, signal)` + `getAuditLimit(limit)`; `validateStudioAuditLogs(response.items, snapshot.id, limit)`. Pass actual requested limit, default 50 for snapshot.auditLogs; for full audit tab can request 200. Query key includes call ID and limit. Load only when appropriate and invalidate after acknowledged write, no worker readiness polling. Audit refresh must not refresh/replace draft snapshot. Historical deleted IDs should not trigger navigation. Handle error, loading, empty separately. Jump uses selection only (no duplicate seeks). Any display of committed audit is not proof of reviewer authentication.
- Preserve raw model probabilities, OP/EMO distinction, moment review invalidation, and separate active/selected utterances. Use parent selection + explicit seek request with callId/seq per 2C-1. No real model integration in this patch.

## Verification

- 15/15 new focused tests; 109/109 combined focused regression on actual Node v22.16.0 using Vitest-to-node:test compatibility shim. Focused real TypeScript 5.8.3 strict/noUnusedLocals/noUnusedParameters check passed on pure code and TSX using local React/Lucide/Button declaration shim. Six TS/TSX files transpiled. Shims and harness not shipped.
- Five native React static-rendering tests supplied, NOT run in sandbox because actual React/ReactDOM/Vitest/Vite dependencies are unavailable. No full repo build, full native Vitest suite or browser runtime claimed. Expected local cumulative Vitest: 212 (192 baseline + 15 + 5). Do not reset DB or run GPU for this package. Keep your fixed Vite proxy config.

PowerShell local: clear inherited `INFERENCE_TRANSPORT` or set `auto`; use local `INFERENCE_BASE_URL=http://127.0.0.1:8001`; `npm run typecheck:server`, `npm test -- --reporter=dot`, `npm run build`. Native tests and production build must pass before 2C-3 acceptance. Real AI serving and independent bundle verification remain separate, no research/test dataset access performed.
