"""CPU contract fixtures only; real DEV parity is a separate operator gate."""
import math
import numpy as np
import pytest
import torch
from scipy.special import softmax
from app.adapters.base import SerItem, SerOutput, enrich_prediction, slice_bounds
from app.adapters.ra_alser_v2_2 import RaAlserV22Model, _softmax, _jsd_base2, clip_digest
from app.adapters.research_audio import decode_research_channels
from verify_parity_dev import compare_policy


def test_reference_float32_probability_math():
    z=np.array([1.,-2.,.4,-100.],dtype=np.float32)
    np.testing.assert_array_equal(_softmax(z),softmax(z))
    assert _softmax(z).dtype==np.float32
    p,q=_softmax(z),_softmax(-z)
    m=(p+q)/2
    expected=np.clip(.5*np.sum(p*np.log2(np.clip(p,1e-12,1)/np.clip(m,1e-12,1))+q*np.log2(np.clip(q,1e-12,1)/np.clip(m,1e-12,1))),0,1)
    assert _jsd_base2(p,q)==pytest.approx(expected,abs=1e-7)


def test_research_quality_and_exact_audio_only():
    class Head(torch.nn.Module):
        def __init__(self,values):super().__init__();self.values=values
        def forward(self,x):return torch.tensor([self.values],dtype=torch.float32)
    class Gate(torch.nn.Module):
        def forward(self,x):self.last=x.clone();return torch.tensor([.4])
    m=RaAlserV22Model.__new__(RaAlserV22Model)
    m.labels=('neutral','happy','sad','angry');m.device=torch.device('cpu');m.alpha_key='0.20';m.conflict_threshold=.25
    m.cal={'T_a':1.4,'T_t':2.6,'T_fuse':.95,'reliability_weights':[1.,0.,0.],'lac_quantiles':{'0.20':.782288849}}
    m.audio_head=Head([1.,.4,-.5,.2]);m.text_head=Head([.1,1.,.2,-.1]);m.gate=Gate();m._encode_text=lambda _:torch.zeros((1,768))
    w=np.ones(4800,np.float32);f=np.ones((7,1024),np.float16);kw=dict(audio_feature=f,clip_sha256=clip_digest(w))
    r=m.predict(w,'hai tu',asr_conf=.8,low_conf_ratio=.2,asr_log_word_count=0.,**kw)
    assert m.gate.last[0,2]==0 and r['gate_beta']==pytest.approx(.2)
    assert r['conflict_alert']==(r['jsd_cross_modal']>.25)
    ao=m.predict(w,'',**kw)
    assert ao['probs_cal']==ao['probs_audio'] and ao['probs_text'] is None and ao['gate_beta']==0 and ao['asr_conf'] is None
    assert ao['reliability_score']==pytest.approx(sorted(ao['probs_cal'].values())[-1]-sorted(ao['probs_cal'].values())[-2])


def test_frozen_policy_flag_passed_to_contract():
    # The frozen model supplies its strict boundary decision; public JSD still recomputed.
    out=SerOutput([.7,.1,.1,.1],[.7,.1,.1,.1],[.1,.7,.1,.1],dict(gate_beta=.1,reliability_score=.6,conformal_set=['neutral'],decision='AUTO_ACCEPT',conflict_alert=True))
    p=enrich_prediction(SerItem('u',0,1,'text','agent'),out)
    assert p['conflictAlert'] is True and p['jsdCrossModal'] > .25
    out.extra['conflict_alert']='false'
    with pytest.raises(ValueError):enrich_prediction(SerItem('u',0,1,'text','agent'),out)


def test_full_clip_sample_rounding():
    for n in (4801,7319,16001,23457,479999,480000):
        assert slice_bounds(n,0,n/16000,n/16000,16000)==(0,n)


def test_waveform_resample_matches_research(tmp_path):
    import soundfile as sf
    from scipy.signal import resample_poly
    sr=22050;n=7331
    x=np.column_stack((np.sin(np.arange(n)*.02)*.2,np.cos(np.arange(n)*.03)*.3)).astype(np.float32)
    p=tmp_path/'stereo.wav';sf.write(p,x,sr,subtype='PCM_16')
    raw,_=sf.read(p,dtype='float32',always_2d=True)
    g=math.gcd(sr,16000);expected=resample_poly(raw,16000//g,sr//g,axis=0).astype(np.float32)
    np.testing.assert_array_equal(decode_research_channels(p),expected)


def test_parity_policy_requires_exact_fields():
    p={'label':'happy','conflict_alert':False,'abstain_reason':None}
    compare_policy(p,p)
    with pytest.raises(ValueError):compare_policy({**p,'conflict_alert':True},p)


def test_dev_selector_rejects_fold_zero(tmp_path):
    import csv,json
    from export_reference_dev import select_dev
    from parity_provenance import digest,SOURCE_HASHES
    repo=tmp_path
    def write_json(p,d):p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(d))
    def write_csv(p,rs):
        p.parent.mkdir(parents=True,exist_ok=True)
        with p.open('w',newline='') as f:
            w=csv.DictWriter(f,fieldnames=list(rs[0]));w.writeheader();w.writerows(rs)
    manifest=repo/'data/manifests/visec_strict_v2.csv';cfg=repo/'configs/data_v2.json'
    clean=[dict(uid=f'dev{i:03d}',split='dev',fold=1,speaker_id='s') for i in range(341)]
    write_csv(manifest,clean);write_json(cfg,{})
    cache=repo/'outputs/ra_alser_v2_final/features';plan=repo/'outputs/ra_alser_v2_2/training/plan.json'
    rs=[dict(**r,dataset='visec',condition='clean',item_id=f"visec:{r['uid']}::clean",asr_text='text') for r in reversed(clean)]
    rs += [dict(uid=f'train{i}',split='train',fold=2,speaker_id='s2',dataset='visec',condition='clean',item_id=f'train{i}',asr_text='text') for i in range(6759-341)]
    meta={'test':False,'n':6759,'manifest':digest(manifest)};write_json(cache/'metadata.json',meta)
    def update():
        write_csv(cache/'items.csv',rs)
        write_json(plan,dict(test_locked=True,seeds=[13,42,2026],source_sha256={k.split('/')[-1]:v for k,v in SOURCE_HASHES.items()},cache_sha256={n:digest(cache/n) for n in ('metadata.json','items.csv')}))
    update();bm={'visec_strict_v2_sha256':digest(manifest),'data_v2_sha256':digest(cfg)}
    selected,*_=select_dev(repo,bm)
    assert [r['uid'] for r in selected]==[f'dev{i:03d}' for i in range(20)]
    rs[-1]['fold']=0;update()
    with pytest.raises(ValueError,match='forbidden split'):select_dev(repo,bm)
