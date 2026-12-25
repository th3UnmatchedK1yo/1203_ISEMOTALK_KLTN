# ISEmoTalk — Package 2C-1 (audited)

Patch-only; apply on top of cumulative Phase 2B (151 baseline Vitest cases).
Four source files, no existing tracked source overwritten. No server/inference, dependencies,
Vite config, routes, QA queue, preview, or AppShell changes. No research data access.
The two Studio components are deliberately not mounted until 2C-3.

## Audit changes
- Use real normalized API peaks; valid all-zero peaks stay zero, malformed/absent peaks are unavailable.
  Max-pool to at most 512 bars (160 in the player); never synthesize replacement bars.
- Positive authoritative duration takes precedence over transcript ends. Fallback to maximum end only
  if duration is unavailable. Clip partially out-of-axis intervals with warnings, omit invalid or fully
  outside intervals from the graphic only; never change source timestamps or inflate short turns.
- Strict half-open sub-lanes (no 50-ms tolerance). Stable ordering and overlapping active IDs.
  Exact-start moment pins separated by visual lanes. Separate model color, actual QA verdict,
  unresolved ABSTAIN/edited input, unavailable prediction, and conflict types using audited helpers.
- Native audio element uses same-origin callAudioUrl. Media state resets on identity/source/attempt
  change, not ordinary data refresh. Sequence cursor stays per call across media remounts.
- Seek commands accepted once, latest valid command wins, wait for metadata, use actual media time
  instead of optimistic playhead. Reject cross-call/stale commands. Manual seek supersedes pending
  auto-play; pause cancels pending autoplay. Explicit reload resumes position without autoplay.
- Playback rejection is separate from media decode/load error; controls remain available after
  autoplay denial. Keyboard controls scoped to focused player controls/ruler (no global Space handler).
- No-audio supports virtual timeline navigation, never pretends audio is playing.
- Match semantic emotion colors in existing CSS. Speaker roles are not physical audio channels.

## Required integration for 2C-2 / 2C-3
Use these public exports without reimplementing business rules:
- `computeTimelineDuration`, `normalizePeaks`, `clampTime`, `timeToPercent`, `getTimelineRange`,
  `layoutSpeakerTracks`, `layoutMomentPins`, `findActiveUtterances`, `filterStudioUtterances`,
  `formatChannelLayoutLabel`, `isSyntheticDemoCall`, `createStudioSeekController`.
- `TranscriptFilterKey`: all/customer/agent/unknown/pending/conflict/flagged.
- `StudioAudioPlayerProps`: existing call/currentTime/onTimeUpdate/onDurationResolved props;
  optional `timelineDuration` and `seekRequest?: StudioSeekRequest | null`.
  **Changed seek contract**: `{ callId: string, time: number, seq: number, autoPlay?: boolean }`.
  `seq` is monotonic nonnegative safe integer for the mounted call, including media retries. Reset on
  a different call. Pass current call ID and never submit a seek on every time update. Prefer false
  autoplay unless requested by user. Audio errors do not report fictitious seek success.
- In 2C-3 keep currentTime, resolved media duration, selectedUtteranceId, and active IDs in parent;
  scope/reset state by call ID (and reset resolved duration when media source/attempt changes).
  `const axisDuration = computeTimelineDuration(resolvedMediaDuration ?? call.duration, previewUtts)`.
  Pass `axisDuration` as timelineDuration to player and duration to DualTrackTimeline. Use
  onDurationResolved to update it. Actual positive media duration is authoritative, not max transcript end.
  Never force currentTime on every query refresh. On no-audio, time update means virtual navigation.
- `DualTrackTimelineProps` preserves Gemini's signature. Segment/moment selection callbacks own
  selection and issue a single seek command; do not issue a second seek from the child. Background
  or ruler invokes onSeek. Overlap active IDs can be calculated with findActiveUtterances; active playback
  must not overwrite manually selected/editing utterance or dirty review draft.
- Pass previewDraftUtterances from pinned review snapshot for hybrid timeline; label draft results
  explicitly in the parent. Stored model moments/summary remain original evidence, not re-inferred from
  edits. Do not reassign physical channels or recalculate evidence after role/text edits.
- No new API endpoints, no system-status polling, no new AI inference.

## Verification completed in sandbox
TypeScript 5.8.3, Node 22.16.0. 18/18 new focused tests and 76/76 total focused frontend
regression (21 + 14 + 9 + 14 + 18) passed through a `vitest` -> `node:test` harness.
Focused strict TypeScript (ES2020, noUnusedLocals, noUnusedParameters) passed. Both TSX files
passed focused typecheck with local React/lucide declaration shims and transpilation.
These shims/harness are NOT shipped. Npm registry DNS failed (EAI_AGAIN); real React/Vitest/Vite,
4 existing TanStack lifecycle tests and 89 backend tests were not rerun here. Native audio browser
runtime, visual layout and responsive performance still require browser acceptance after 2C-3.
Expected native local Vitest count: 151 + 18 = 169 (assuming cumulative 2B baseline).
