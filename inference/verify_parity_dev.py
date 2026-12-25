#!/usr/bin/env python3
"""Compare live single-pass candidate against the independent research DEV exporter."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
from parity_provenance import EXPECTED_BUNDLE, SOURCE_HASHES, source_digest, verify_source, verify_bundle, versions

LABELS = {'neutral','happy','sad','angry'}
DISTS = ('probs_audio','probs_text','probs_cal')
SCALARS = ('gate_beta','jsd_cross_modal','reliability_score')
TOL = 1e-3
ROOT = Path(__file__).resolve().parent
FILES = ('app/adapters/ra_alser_v2_2.py','app/adapters/base.py','app/adapters/ser_checkpoint.py','app/adapters/__init__.py','app/service.py','app/audio.py','app/adapters/research_audio.py','app/config.py','app/main.py','verify_parity_dev.py','export_reference_dev.py','parity_provenance.py')


def digest(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def fingerprint():
    return {f:digest(ROOT/f) for f in FILES}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def compare_prediction(actual, expected):
    diffs = {}
    for key in (*DISTS,*SCALARS):
        require(key in actual and key in expected,f'Missing {key}')
        a,b=actual[key],expected[key]
        if a is None or b is None:
            require(a is None and b is None,f'Null mismatch {key}');diffs[key]=0.0;continue
        if key in DISTS:
            require(isinstance(a,dict) and isinstance(b,dict) and set(a)==LABELS and set(b)==LABELS,f'Label mismatch {key}')
            require(all(math.isfinite(v) and 0<=v<=1 for v in [*a.values(),*b.values()]) and abs(sum(a.values())-1)<TOL and abs(sum(b.values())-1)<TOL,f'Invalid distribution {key}')
            diffs[key]=max(abs(a[e]-b[e]) for e in LABELS)
        else:
            require(math.isfinite(a) and math.isfinite(b) and 0<=a<=1 and 0<=b<=1,f'Invalid {key}')
            diffs[key]=abs(a-b)
    for key in ('conformal_set','decision'):
        require(key in actual and key in expected,f'Missing {key}')
        require(actual[key]==expected[key],f'Mismatch {key}: {actual[key]} != {expected[key]}')
    require(all(v<TOL for v in diffs.values()),f'Numerical mismatch {diffs}')
    return diffs


def read_reference(path, dev_manifest, root, expected_bundle):
    # Manifest is an independently prepared DEV-only allowlist from research split metadata.
    rows=json.loads(Path(dev_manifest).read_text())
    require(isinstance(rows,list),'DEV manifest must be list')
    allowed={}
    for row in rows:
        require(row['dataset']=='VISEC' and row['split']=='dev' and row['fold']==1 and row['condition']=='clean','Not a DEV clean fold-1 manifest')
        require(row['id'] not in allowed,'Duplicate manifest id');allowed[row['id']]=row
    ref=json.loads(Path(path).read_text())
    require(ref['bundleSha256']==expected_bundle,'Reference bundle mismatch')
    require(ref['schema']==2 and ref['researchCommit'] and ref['referenceImplementationSha256']==source_digest() and ref['researchSourceSha256']==SOURCE_HASHES,'Wrong independent reference provenance')
    require(ref['runtimeVersions']==versions(),'Reference/runtime version mismatch')
    cases=ref['cases'];require(len(cases)==20 and len({x['id'] for x in cases})==20,'Exactly 20 distinct DEV samples required')
    for case in cases:
        row=allowed.get(case['id']);require(row is not None,'Reference ID not in DEV allowlist')
        require(case['audioSha256']==row['audioSha256'],'Reference/manifest audio hash mismatch')
        audio=(root/row['audio']).resolve();require(audio.is_relative_to(root) and audio.is_file(),'Unsafe DEV audio path')
        require(digest(audio)==row['audioSha256'],'DEV audio bytes mismatch')
        for k in ('text','asr_conf','low_conf_ratio','asr_log_word_count','log_duration','waveSha256','multimodal','audio_only'):require(k in case,f'Missing reference field {k}')
        require(isinstance(case['text'],str) and case['text'].strip(),'Expected nonempty reference transcript')
        case['_audio']=audio
    return ref


QUALITY = ('asr_conf','low_conf_ratio','asr_log_word_count','log_duration')
FEATURES = ('audio_feature','text_feature')
MEASURES = (*DISTS,*SCALARS,*QUALITY,*FEATURES)


def compare_policy(actual, expected):
    for k in ('label','conflict_alert','abstain_reason'):
        require(k in actual and k in expected and actual[k]==expected[k], f'Policy mismatch {k}')


def check_report(path):
    d=json.loads(Path(path).read_text());expected=os.environ['ISEMO_EXPECTED_BUNDLE_SHA256']
    require(d['schema']==2 and d['status']=='PASS' and d['n']==20 and d['bundleSha256']==expected==EXPECTED_BUNDLE and d['codeSha256']==fingerprint(),'Report stale or not PASS')
    require(d['researchSourceSha256']==SOURCE_HASHES and d['referenceImplementationSha256']==source_digest(),'Wrong reference implementation')
    require(verify_source(Path.home()/'research/qdser_kltn')==d['researchCommit'],'Research provenance changed')
    bm=verify_bundle(Path(os.environ['ISEMO_BUNDLE_DIR']))
    require(d['splitManifestSha256']==bm['visec_strict_v2_sha256']==digest(Path.home()/'research/qdser_kltn/data/manifests/visec_strict_v2.csv'),'Frozen DEV manifest changed')
    require(d['runtimeVersions']==versions(),'Runtime versions changed')
    require(d['referenceSha256'] and d['devManifestSha256'] and d['splitManifestSha256'],'Missing reference provenance')
    require(d['decisionMatches']==40 and d['conformalSetMatches']==40 and d['audioFallbackMatches']==20 and d['asrMatches']==20 and d['waveMatches']==20 and d['apiContractMatches']==40 and d['encoderCalls']==20,'Incomplete parity report')
    require(set(d['max_abs_diff'])==set(MEASURES) and all(math.isfinite(x) and 0<=x<TOL for x in d['max_abs_diff'].values()),'Invalid parity tolerances')
    print('DEV parity report matches reviewed research, current serving code, runtime and frozen digest.')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--check-report',type=Path);p.add_argument('--reference',type=Path);p.add_argument('--dev-manifest',type=Path);p.add_argument('--dev-root',type=Path);p.add_argument('--report',type=Path)
    p.add_argument('--research',type=Path,default=Path.home()/'research/qdser_kltn')
    a=p.parse_args()
    if a.check_report:check_report(a.check_report);return
    require(all((a.reference,a.dev_manifest,a.dev_root,a.report)),'Independent DEV reference, manifest, root and report path required; no fallback')
    require(not a.report.exists(),'Report output must be new; do not overwrite old evidence')
    require(os.environ.get('HF_HUB_OFFLINE')=='1','Require offline pinned backbones')
    expected=os.environ['ISEMO_EXPECTED_BUNDLE_SHA256'];require(expected==EXPECTED_BUNDLE,'Incorrect expected digest')
    repo=a.research.resolve(strict=True);root=a.dev_root.resolve(strict=True);bundle=Path(os.environ['ISEMO_BUNDLE_DIR']).resolve(strict=True)
    require(not a.report.resolve().is_relative_to(repo),'Report must not modify research')
    commit=verify_source(repo); bm=verify_bundle(bundle)
    from export_reference_dev import select_dev
    selected,meta,split_hash,cache_hash=select_dev(repo,bm)
    ref=read_reference(a.reference,a.dev_manifest,root,expected)
    require(ref['researchCommit']==commit and ref['splitManifestSha256']==split_hash and ref['cacheItemsSha256']==cache_hash,'Reference split/cache provenance mismatch')
    require([x['id'] for x in ref['cases']]==[x['item_id'] for x in selected],'Reference selection differs from fixed DEV protocol')
    for case,row in zip(ref['cases'],selected):require(case['_audio']==Path(row['audio_path']).resolve(strict=True),'Reference audio path differs from frozen DEV cache')
    import numpy as np
    import torch
    import time
    from app.adapters.base import SerItem, enrich_prediction, slice_bounds
    from app.adapters.ra_alser_v2_2 import SharedPhoWhisperAsr, SR, clip_digest
    from app.adapters.research_audio import decode_research_channels
    from app.adapters.ser_checkpoint import CheckpointSer
    feature_file=a.reference.parent/'reference-features.npz'
    require(digest(feature_file)==ref['featuresSha256'],'Reference feature bytes changed')
    with np.load(feature_file,allow_pickle=False) as data:
        ra,rt,rq=(data[k].copy() for k in ('a','t','q'))
    require(ra.shape==(20,7,1024) and rt.shape==(20,768) and rq.shape==(20,4) and ra.dtype==rt.dtype==np.float16 and rq.dtype==np.float32 and all(np.isfinite(x).all() for x in (ra,rt,rq)),'Invalid reference feature arrays')
    require(torch.cuda.is_available(),'CUDA required')
    require(Path(meta['segmenter_dir']).resolve()==Path(os.environ['ISEMO_VNCORENLP_DIR']).resolve(strict=True),'Wrong segmenter')
    checkpoint=CheckpointSer('app.adapters.ra_alser_v2_2:load_ra_alser_v2_2',str(bundle/'backbone_manifest.json'))
    model=checkpoint._load()
    asr=SharedPhoWhisperAsr(device='cuda')
    maxima={k:0.0 for k in MEASURES};elapsed=[];encoder_calls=0
    def record(k,diff):
        require(math.isfinite(diff) and diff<TOL,f'{k} parity mismatch {diff:.9g}')
        maxima[k]=max(maxima[k],float(diff))
    def as_public(p):
        return dict(probs_audio=p['acoustic']['probs'] if p['acoustic'] else None,probs_text=p['lexical']['probs'] if p['lexical'] else None,probs_cal=p['fused']['probs'],gate_beta=p['gateBeta'],jsd_cross_modal=p['jsdCrossModal'],reliability_score=p['reliabilityScore'],conformal_set=p['conformalSet'],decision=p['decision'],label=p['fused']['emotion'],conflict_alert=p['conflictAlert'],abstain_reason=p['abstainReason'])
    for i,case in enumerate(ref['cases']):
        wave=decode_research_channels(case['_audio'],SR).mean(axis=1,dtype=np.float32)[:30*SR]
        require(clip_digest(wave)==case['waveSha256'],'Research/serving waveform bytes differ')
        dur=len(wave)/SR;require(dur>=.3,'DEV clip shorter than supported pooled segment')
        before=encoder_calls
        def count(*_):
            nonlocal encoder_calls
            encoder_calls+=1
        hook=model.pw.model.encoder.register_forward_hook(count)
        try:
            torch.cuda.synchronize();start=time.monotonic()
            segs=asr.transcribe_spans(wave,SR,dur,[(0,dur)])
            require(len(segs)==1,'Expected one exact DEV ASR segment');seg=segs[0]
            require(seg.text==case['text'],'Reference ASR transcript differs')
            q=np.asarray([seg.asr_conf,seg.low_conf_ratio,seg.asr_log_word_count,math.log1p(dur)],dtype=np.float32)
            for j,k in enumerate(QUALITY):
                record(k,abs(float(q[j])-float(case[k])))
                record(k,abs(float(q[j])-float(rq[i,j])))
            i0,i1=slice_bounds(len(wave),seg.start,seg.end,dur,SR)
            require(i0==0 and i1==len(wave),'ASR clip does not match full reference waveform')
            record('audio_feature',float(np.max(np.abs(np.asarray(seg.audio_feature,np.float32)-ra[i].astype(np.float32)))))
            kw={'audio_feature':seg.audio_feature,'clip_sha256':seg.clip_sha256,'asr_log_word_count':seg.asr_log_word_count}
            live=model.predict(wave,seg.text,asr_conf=seg.asr_conf,low_conf_ratio=seg.low_conf_ratio,**kw)
            torch.cuda.synchronize();elapsed.append(time.monotonic()-start)
            ao=model.predict(wave,'',**kw)
            require(ao['probs_audio']==ao['probs_cal'] and ao['probs_text'] is None and ao['gate_beta']==0,'Audio-only fallback is not exact')
            # Also test actual checkpoint wrapper and public Contract v2 metadata conversion.
            items=[SerItem('dev',0,dur,seg.text,'unknown',seg.asr_conf,seg.low_conf_ratio,seg.audio_feature,seg.clip_sha256,seg.asr_log_word_count),SerItem('dev-audio',0,dur,'','unknown',None,None,seg.audio_feature,seg.clip_sha256,None)]
            outs=checkpoint.predict(items,lambda *_:wave)
            publics=[enrich_prediction(it,out,mock=False) for it,out in zip(items,outs)]
            require(len(publics)==2 and all(x['metadataStatus']=='complete' for x in publics),'Public contract metadata incomplete')
            # Independent text feature diagnostic: only verifier invokes this extra lexical pass.
            text_feature=model._encode_text(seg.text).cpu().numpy()[0]
            record('text_feature',float(np.max(np.abs(text_feature-rt[i].astype(np.float32)))))
            for actual,exp in ((live,case['multimodal']),(ao,case['audio_only']),(as_public(publics[0]),case['multimodal']),(as_public(publics[1]),case['audio_only'])):
                for k,v in compare_prediction(actual,exp).items():record(k,v)
                compare_policy(actual,exp)
        finally:hook.remove()
        require(encoder_calls-before==1,'More than one acoustic encoder call for exact DEV clip')
        print(f'DEV {i+1}/20: PASS (waveform, ASR, features, heads, policy, API, single-pass)',flush=True)
    d={'schema':2,'status':'PASS','n':20,'bundleSha256':expected,'codeSha256':fingerprint(),'researchCommit':commit,'researchSourceSha256':SOURCE_HASHES,'referenceImplementationSha256':source_digest(),'referenceSha256':digest(a.reference),'devManifestSha256':digest(a.dev_manifest),'splitManifestSha256':split_hash,'runtimeVersions':versions(),'max_abs_diff':maxima,'asrMatches':20,'waveMatches':20,'decisionMatches':40,'conformalSetMatches':40,'audioFallbackMatches':20,'apiContractMatches':40,'encoderCalls':encoder_calls,'servingSecondsPerClip':elapsed,'referenceFrontendSeconds':ref['referenceFrontendSeconds']}
    os.umask(0o077);a.report.parent.mkdir(parents=True,exist_ok=True)
    with a.report.open('x') as f:json.dump(d,f,indent=2,allow_nan=False)
    print(json.dumps(d,indent=2))

if __name__=='__main__':main()
