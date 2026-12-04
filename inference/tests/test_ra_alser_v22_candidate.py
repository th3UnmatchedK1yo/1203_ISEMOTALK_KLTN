import hashlib
import json
import numpy as np
import pytest
import torch
from app.adapters.ra_alser_v2_2 import verify_frozen_bundle_dir, validate_calibration, mask_pool, rms_hangover_vad, RaAlserV22Model
from app.adapters.base import ModelNotReady


def make_bundle(tmp_path, monkeypatch):
    files = {}
    for name in ('audio.pt','text.pt','gate.pt','calibration.json','backbone_manifest.json'):
        (tmp_path/name).write_bytes(name.encode())
        files[name] = hashlib.sha256(name.encode()).hexdigest()
    manifest = {'status':'frozen','files_sha256':files}
    (tmp_path/'bundle_manifest.json').write_text(json.dumps(manifest))
    digest = hashlib.sha256((tmp_path/'bundle_manifest.json').read_bytes()).hexdigest()
    (tmp_path/'verification.json').write_text(json.dumps({'status':'verified','bundleSha256':digest}))
    monkeypatch.setenv('ISEMO_EXPECTED_BUNDLE_SHA256',digest)
    return digest


def test_bundle_integrity_and_tamper(tmp_path,monkeypatch):
    make_bundle(tmp_path,monkeypatch)
    assert verify_frozen_bundle_dir(tmp_path)[0]
    (tmp_path/'gate.pt').write_bytes(b'tampered')
    assert not verify_frozen_bundle_dir(tmp_path)[0]


def test_missing_external_digest(tmp_path,monkeypatch):
    make_bundle(tmp_path,monkeypatch)
    monkeypatch.delenv('ISEMO_EXPECTED_BUNDLE_SHA256')
    assert not verify_frozen_bundle_dir(tmp_path)[0]


def test_candidate_disabled_by_default(tmp_path,monkeypatch):
    make_bundle(tmp_path,monkeypatch)
    monkeypatch.delenv('ISEMO_RA_SERVING_CANDIDATE',raising=False)
    with pytest.raises(ModelNotReady,match='not enabled'):
        RaAlserV22Model({'_config_dir':str(tmp_path)})


def test_calibration_fail_closed():
    cal={'T_a':1,'T_t':1,'T_fuse':1,'alpha':.2,'lac_quantiles':{'0.20':.8},'reliability_weights':[.5,.3,.2]}
    validate_calibration(cal)
    for patch in ({'T_a':0},{'T_t':float('nan')},{'lac_quantiles':{}},{'reliability_weights':[1,2,3]}):
        with pytest.raises(ModelNotReady): validate_calibration({**cal,**patch})


def test_valid_frame_pooling():
    h=torch.tensor([[[1.,2.],[3.,4.],[100.,100.]]])
    result=mask_pool((h,),[.04]);assert result.shape==(1,1,4)
    torch.testing.assert_close(result[0,0],torch.tensor([2.,3.,1.,1.]))


def test_vad_silence_not_speech():
    assert rms_hangover_vad(np.zeros(16000))==[]
    assert rms_hangover_vad(np.zeros(20))==[]
    assert rms_hangover_vad(np.array([np.nan]))==[]
