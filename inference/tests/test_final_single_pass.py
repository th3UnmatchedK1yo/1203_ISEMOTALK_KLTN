import math
import numpy as np
import pytest
from app.adapters.base import ModelNotReady,slice_bounds
from app.adapters.ra_alser_v2_2 import token_quality,clip_digest,checked_pooled_feature
from verify_parity_dev import compare_prediction


def test_token_quality_not_one_minus_confidence():
    c,low=token_quality(np.log(np.array([.2,.8,.9])))
    assert c==pytest.approx((.2*.8*.9)**(1/3))
    assert low==pytest.approx(1/3)
    assert low!=pytest.approx(1-c)
    assert token_quality(np.array([]))==(None,None)
    with pytest.raises(ModelNotReady):token_quality(np.array([math.nan]))


def test_cached_feature_exact_clip_only():
    wave=np.arange(4800,dtype=np.float32);f=np.ones((7,1024),dtype=np.float32)
    np.testing.assert_array_equal(checked_pooled_feature(wave,f,clip_digest(wave)),f)
    with pytest.raises(ModelNotReady):checked_pooled_feature(wave+1,f,clip_digest(wave))
    with pytest.raises(ModelNotReady):checked_pooled_feature(wave,f[:3],clip_digest(wave))


def test_short_clip_bounds_match_ser_padding():
    i,j=slice_bounds(16000,0.2,0.4,1.0,16000)
    assert j-i>=4800 and 0<=i<j<=16000


def test_parity_comparator_rejects_nonfinite_missing_or_disagreeing_values():
    p={'neutral':.7,'happy':.1,'sad':.1,'angry':.1}
    d={'probs_audio':p,'probs_text':None,'probs_cal':p,'gate_beta':0.,'jsd_cross_modal':None,'reliability_score':.4,'conformal_set':['neutral'],'decision':'AUTO_ACCEPT'}
    assert max(compare_prediction(d,d).values())==0
    for patch in ({'gate_beta':.1},{'reliability_score':float('nan')},{'conformal_set':[]},{'decision':'ABSTAIN'},{'probs_text':p}):
        with pytest.raises(ValueError):compare_prediction({**d,**patch},d)
