# ISEmoTalk Phase 1A - audited inference contract

Target: th3UnmatchedK1yo/1203_ISEMOTALK_KLTN, main commit cbc8714d1c90ca0056399a52e7082aa9647b7dfd.
This bundle replaces only the six Gemini inference files, plus a separate pytest regression file. It does not change Express, SQLite, React, the research repo, trained weights, or data. No GitHub push or deployment has been performed.

## Contract decisions
- Canonical emotion labels: neutral, happy, sad, angry. Each modality keeps full normalized probabilities, not rounded values. Missing modalities stay null.
- Mock LAC qhat=.78 and mock reliability/gates are illustrative only. Real missing metadata stays null; no AUTO_ACCEPT from a guessed calibration. Empty LAC sets remain empty and abstain. Real model metadata must be supplied by the final bundle; the web's conservative singleton policy is provisional.
- jsdCrossModal is the base-2 JSD of the exposed modality probability vectors (jsdBasis identifies this). Threshold .25 is a UI configuration, not a validated detector of sarcasm or incorrect modality. Confirm research units and probability stage before model integration.
- Legacy /v1 path endpoints remain enabled by default for local development; remote config ISEMO_ALLOW_PATH_ENDPOINTS=0 requires a nonempty ISEMO_API_KEY (or INFERENCE_API_KEY). /health is liveness only; /v1/health has adapter details.
- POST /v1/analyze accepts file, agent_channel, optional utterances_json. It uses a disposable upload and no remote audio cache. It runs inference in a threadpool, serializes full analyzes per process, validates timestamps and IDs, enforces configured file size and duration caps, and cleans the temporary file. A provided empty transcript can be analyzed only if an explicit timed utterance is supplied. No fake VAD or ASR confidence is generated.
- ISEMO_MAX_UPLOAD_MB default 300, ISEMO_MAX_DURATION_SEC default 10800 (match old Express limits). Reduce these for the public demo and enforce request/body limits upstream as multipart parsing happens before the handler. Add ffmpeg protocol/demuxer hardening, worker timeouts and rate limits before public deployment.
- The existing PhoWhisper-small default is retained pending confirmation of the training ASR model. The existing PhoWhisper adapter does not output asrConf. Verify script currently binds config/factory, not checkpoint hashes; extend model bundle verification before deployment.

## Run on Windows (in the new branch / clean worktree)
Install missing inference dependencies in the existing environment if needed:
```
cd inference
.\.venv\Scripts\python.exe -m pip install python-multipart pytest httpx
$env:ISEMO_MODE='mock'
$env:ISEMO_ASR='mock'
$env:ISEMO_DIARIZATION='mock'
$env:ISEMO_SER='mock'
$env:ISEMO_ALLOW_PATH_ENDPOINTS='1'
.\.venv\Scripts\python.exe -m pytest -q tests/test_phase1a.py
```
FFmpeg and ffprobe must be on PATH. Tests use generated WAV and a fake checkpoint object for NumPy/label-order validation. Existing local environment needs FastAPI with Pydantic v2, numpy, uvicorn. Existing inference .env and shell environment can affect startup.

## Test evidence
16 pytest cases passed in an isolated Python 3 environment using the patched six files, actual ffmpeg/ffprobe, a copied audio helper and a mock-only adapter builder (not a complete Git checkout). This does NOT validate real ASR, real diarization, trained RA-ALSER, Express, React, or Modal deployment. Re-run in the actual repository before merging.
