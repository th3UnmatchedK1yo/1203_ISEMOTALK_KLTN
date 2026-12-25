"""Mock API regression + real adapter contract tests (no training data/checkpoints)."""
from dataclasses import replace
import io
import json
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient
from app.adapters.base import EMOTIONS, SerItem, SerOutput, compute_lac_conformal_set, enrich_prediction
from app.adapters.ser_checkpoint import CheckpointSer
from app.config import Settings
from app.main import create_app


def settings(tmp_path, **kw):
    return replace(Settings.load(), mode='mock', asr='mock', diarization='mock', ser='mock', uploads_dir=tmp_path, api_key='', allow_path_endpoints=True, lac_qhat=.78, conflict_jsd_threshold=.25, **kw)


def wav_bytes(seconds=3):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as f:
        f.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        f.writeframes((np.sin(np.arange(16000*seconds)*.04)*1000).astype('<i2').tobytes())
    return buf.getvalue()


def analyze(client, data=None, headers=None, raw=None):
    return client.post('/v1/analyze', files={'file': ('call.wav', wav_bytes() if raw is None else raw, 'audio/wav')}, data=data or {}, headers=headers or {})


def test_empty_lac():
    assert compute_lac_conformal_set([.25]*4, .2) == []
    p = enrich_prediction(SerItem('x',0,1,'a','agent'), SerOutput([.25]*4), lac_qhat=.2, mock=True)
    assert p['conformalSet'] == [] and p['decision'] == 'ABSTAIN'
    assert p['abstainReason'] == 'CONFORMAL_EMPTY'


def test_real_no_fabricated_metadata():
    p = enrich_prediction(SerItem('x',0,1,'a','agent'), SerOutput([.9,.04,.03,.03]))
    assert p['decision'] == 'ABSTAIN'
    assert p['conformalSet'] is p['gateBeta'] is p['reliabilityScore'] is None
    assert p['abstainReason'] == 'MODEL_METADATA_UNAVAILABLE'


def test_real_empty_set_preserved():
    p = enrich_prediction(SerItem('x',0,1,'a','agent'), SerOutput([.25]*4, extra={'gate_beta':.2,'reliability_score':.4,'conformal_set':[],'decision':'AUTO_ACCEPT'}))
    assert p['conformalSet'] == [] and p['decision'] == 'ABSTAIN'


def test_real_checkpoint_numpy_and_label_order(tmp_path):
    class Model:
        def predict(self, wave, text, speaker, asr_conf=None):
            assert asr_conf == .8
            return {'probs_cal': np.array([.1,.2,.3,.4]), 'probs_audio':np.array([.1,.2,.3,.4]), 'probs_text':np.array([.2,.1,.3,.4])}
    adapter = CheckpointSer('', '', True)
    adapter._model = Model()
    adapter._accepts_asr_conf = True
    adapter._labels = ['angry','sad','happy','neutral']
    out = adapter.predict([SerItem('x',0,1,'abc','customer',.8)], lambda *_: np.ones(16000))[0]
    assert out.fused == [.4,.3,.2,.1]


def test_multipart_three_states_and_cleanup(tmp_path):
    svc_app = create_app(settings(tmp_path))
    with TestClient(svc_app) as client:
        r = analyze(client)
        assert r.status_code == 200, r.text
        body = r.json(); preds = body['predictions']
        assert body['provenance'] == 'mock'
        assert {"validate", "transcribe", "emotion"} <= body["stageDurationsMs"].keys()
        assert all(np.isfinite(n) and n >= 0 for n in body["stageDurationsMs"].values())
        assert body['contractVersion'] == 'ra_alser_v2'
        assert any(p['decision']=='AUTO_ACCEPT' for p in preds)
        assert any(p['decision']=='ABSTAIN' and p['conflictAlert'] for p in preds)
        assert any(p['abstainReason']=='LOW_ASR_CONFIDENCE' for p in preds)
        assert all(set(p['fused']['probs'])==set(EMOTIONS) and abs(sum(p['fused']['probs'].values())-1)<1e-9 for p in preds)
        assert svc_app.state.service._cache is None


def test_missing_text_audio_fallback(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        r = analyze(client, {'utterances_json':json.dumps([{'id':'x','start':0,'end':1,'text':'','speaker':'agent'}])})
        assert r.status_code == 200, r.text
        assert set(r.json()["stageDurationsMs"]) == {"validate", "emotion"}
        p = r.json()['predictions'][0]
        assert p['fused']['probs'] == p['acoustic']['probs']
        assert p['lexical'] is p['jsdCrossModal'] is p['asrConf'] is None
        assert p['gateBeta'] == 0 and not p['conflictAlert']


@pytest.mark.parametrize('override', ['[]','{"a":1}','[null]','[{"start":2,"end":1}]','[{"start":0,"end":1,"asrConf":2}]','[{"id":"x","start":0,"end":1},{"id":"x","start":1,"end":2}]'])
def test_bad_overrides(tmp_path, override):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert analyze(client, {'utterances_json':override}).status_code == 422


def test_auth_and_remote_path_disabled(tmp_path):
    cfg = replace(settings(tmp_path), api_key='test-key', allow_path_endpoints=False)
    with TestClient(create_app(cfg)) as client:
        assert client.get('/health').status_code == 200
        assert client.get('/v1/health').status_code == 401
        assert analyze(client).status_code == 401
        assert client.post('/v1/audio/probe', json={'path':'abc'}, headers={'X-API-Key':'test-key'}).status_code == 403
        assert analyze(client, headers={'X-API-Key':'test-key'}).status_code == 200


def test_legacy_endpoints(tmp_path):
    p = tmp_path/'call.wav'; p.write_bytes(wav_bytes())
    with TestClient(create_app(settings(tmp_path))) as client:
        assert client.post('/v1/audio/probe',json={'path':str(p)}).status_code == 200
        tr = client.post('/v1/transcribe',json={'path':str(p)}).json()
        dz = client.post('/v1/diarize',json={'path':str(p),'segments':tr['segments']})
        assert dz.status_code == 200
        utts = [dict(u,id=str(i)) for i,u in enumerate(tr['segments'])]
        out = client.post('/v1/emotion',json={'path':str(p),'utterances':utts})
        assert out.status_code == 200 and out.json()['predictions']


def test_limits(tmp_path):
    with TestClient(create_app(replace(settings(tmp_path), max_upload_bytes=10))) as client:
        assert analyze(client).status_code == 413
    with TestClient(create_app(replace(settings(tmp_path), max_duration_sec=1))) as client:
        assert analyze(client).status_code == 400


def test_out_of_bounds(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert analyze(client, {'utterances_json':json.dumps([{'start':5,'end':6}])}).status_code == 400


@pytest.mark.parametrize('jsd,expected', [(0.25, False), (0.250001, True)])
def test_conflict_threshold_is_strict(monkeypatch, jsd, expected):
    monkeypatch.setattr("app.adapters.base.compute_jsd_base2", lambda *_: jsd)
    probs = [.7, .1, .1, .1]
    output = SerOutput(probs, acoustic=probs, lexical=probs)
    p = enrich_prediction(SerItem('x', 0, 1, 'a', 'agent'), output, mock=True)
    assert p['conflictAlert'] is expected
