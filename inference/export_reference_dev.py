#!/usr/bin/env python3
"""Independent reference: ONLY reviewed research functions, original DEV split, no TEST evaluation.
Writes private evidence outside research. No imports from app or serving adapter.
"""
from __future__ import annotations
import argparse
import csv
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from parity_provenance import (EXPECTED_BUNDLE, SOURCE_HASHES, digest, require,
                               source_digest, verify_bundle, verify_source, versions)


def rows(p):
    with Path(p).open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def select_dev(repo, bundle_manifest):
    """Select first 20 eligible IDs in stable lexicographic order, before any live inference.
    Only cached nonempty ASR, clean VISEC fold 1. Read metadata, never TEST waveforms.
    """
    manifest = repo/'data/manifests/visec_strict_v2.csv'
    cfg = repo/'configs/data_v2.json'
    require(digest(manifest)==bundle_manifest['visec_strict_v2_sha256'], 'Frozen split manifest mismatch')
    require(digest(cfg)==bundle_manifest['data_v2_sha256'], 'Frozen data config mismatch')
    dev = [r for r in rows(manifest) if r['split'].lower()=='dev']
    require(len(dev)==341 and all(int(r['fold'])==1 for r in dev), 'Unexpected DEV split')
    by_uid = {r['uid']:r for r in dev}
    require(len(by_uid)==341, 'Duplicate DEV UID')
    cache = repo/'outputs/ra_alser_v2_final/features'
    meta = json.loads((cache/'metadata.json').read_text())
    plan = json.loads((repo/'outputs/ra_alser_v2_2/training/plan.json').read_text())
    require(meta['test'] is False and meta['n']==6759 and meta['manifest']==digest(manifest), 'Unexpected cache provenance')
    require(plan['test_locked'] is True and plan['seeds']==[13,42,2026], 'Wrong frozen train plan')
    for name in ('train_v2.py','calibrate_eval.py','metrics_utils.py','data_utils.py'):
        require(plan['source_sha256'][name]==SOURCE_HASHES['src/ra_alser_v2_2/'+name], f'Frozen training source mismatch: {name}')
    for name in ('metadata.json','items.csv'):
        require(digest(cache/name)==plan['cache_sha256'][name], f'Cache provenance mismatch: {name}')
    all_rows = rows(cache/'items.csv')
    require(len(all_rows)==6759 and all(r['split'] in ('train','dev','external') and int(r['fold'])!=0 for r in all_rows), 'Cache contains forbidden split')
    clean = [r for r in all_rows if r['dataset'].lower()=='visec' and r['split']=='dev' and r['condition']=='clean']
    require(len(clean)==341 and len({r['uid'] for r in clean})==341, 'Wrong DEV clean cache count')
    for r in clean:
        m = by_uid.get(r['uid'])
        require(m is not None and int(r['fold'])==1 and r['speaker_id']==m['speaker_id'] and r['item_id']==f"visec:{r['uid']}::clean", 'DEV cache/split identity mismatch')
    require({r['uid'] for r in clean}==set(by_uid), 'DEV clean coverage mismatch')
    selected=sorted((r for r in clean if r['asr_text'].strip()),key=lambda r:r['item_id'])[:20]
    require(len(selected)==20, 'Insufficient eligible DEV samples')
    return selected, meta, digest(manifest), digest(cache/'items.csv')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--research',type=Path,required=True)
    p.add_argument('--bundle',type=Path,required=True)
    p.add_argument('--segmenter',type=Path,required=True)
    p.add_argument('--dev-root',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    args=p.parse_args()
    os.umask(0o077)
    repo=args.research.resolve(strict=True);bundle=args.bundle.resolve(strict=True)
    root=args.dev_root.resolve(strict=True);out=args.out.resolve()
    require(out.is_dir() and not any(out.iterdir()) and not out.is_relative_to(repo), 'Evidence directory must be empty, outside research')
    require(os.environ.get('HF_HUB_OFFLINE')=='1', 'Require offline pinned backbones')
    require(os.environ.get('ISEMO_EXPECTED_BUNDLE_SHA256')==EXPECTED_BUNDLE, 'Missing independent digest')
    commit=verify_source(repo); bm=verify_bundle(bundle)
    selected, meta, manifest_hash, cache_hash=select_dev(repo,bm)
    require(Path(meta['segmenter_dir']).resolve()==args.segmenter.resolve(strict=True), 'Segmenter differs from research cache')
    back=json.loads((bundle/'backbone_manifest.json').read_text());cal=json.loads((bundle/'calibration.json').read_text())
    require(meta['pw_rev']==back['phowhisper_rev'] and meta['pb_rev']==back['phobert_rev'], 'Backbone/cache revisions mismatch')
    # Import only these actual research modules; never import final_test_eval.
    sys.dont_write_bytecode=True
    os.environ['RA_WORK']=str(repo)
    sys.path[:0]=[str(repo/'src/ra_alser_v2_2'),str(repo/'src/ra_alser_v2')]
    import torch
    import numpy as np
    import extract_features as ext
    import train_v2 as train
    import calibrate_eval as ce
    import data_utils as du
    import metrics_utils as mu
    modules={'src/ra_alser_v2/extract_features.py':ext,'src/ra_alser_v2_2/train_v2.py':train,'src/ra_alser_v2_2/calibrate_eval.py':ce,'src/ra_alser_v2_2/data_utils.py':du,'src/ra_alser_v2_2/metrics_utils.py':mu}
    require(all(Path(m.__file__).resolve()==repo/n and digest(m.__file__)==SOURCE_HASHES[n] for n,m in modules.items()), 'Wrong imported research module')
    require(torch.cuda.is_available(), 'CUDA required; no CPU fallback')
    require((ext.PW_REV,ext.PB_REV,ext.LABELS)==(back['phowhisper_rev'],back['phobert_rev'],back['label_order']), 'Reference revision/order mismatch')
    # Validate every selected path before loading any waveform.
    allow=[]
    for r in selected:
        audio=Path(r['audio_path']).resolve(strict=True)
        require(audio.is_file() and audio.is_relative_to(root), 'DEV audio outside authorized root')
        allow.append(dict(id=r['item_id'],dataset='VISEC',split='dev',fold=1,condition='clean',audio=str(audio.relative_to(root)),audioSha256=digest(audio)))
    require(len({r['audioSha256'] for r in allow})==20,'Duplicate DEV audio bytes')
    front=ext.SharedFrontend(str(args.segmenter), 'cuda')
    a_head=train.load_model(bundle/'audio.pt',back['audio_kind'],1536,'cuda')
    t_head=train.load_model(bundle/'text.pt',back['text_kind'],1536,'cuda')
    gate=train.Gate(False).to('cuda');gate.load_state_dict(torch.load(bundle/'gate.pt',map_location='cuda',weights_only=True));gate.eval()
    cases=[];aa=[];tt=[];qq=[];elapsed=[]
    @torch.inference_mode()
    def predict(a,t,q,has_text):
        ht=np.array([has_text],bool)
        tensor=lambda x:torch.as_tensor(x,dtype=torch.float32,device='cuda')
        a,t,q=map(lambda x:np.asarray(x,dtype=np.float32),(a,t,q))
        za=a_head(tensor(a),tensor(t),tensor(q),None,None)[0].cpu().numpy()
        zt=t_head(tensor(a),tensor(t),tensor(q),None,None)[0].cpu().numpy()
        z=train.fuse(gate,cal,za,zt,q,ht,'cuda')
        return ce.predict_records(z,cal,ht,q,np.array([True]))[0]
    for i,r in enumerate(allow):
        audio=root/r['audio']; wave=ext.read_wave(audio)[:30*ext.SR]
        require(wave.dtype==np.float32 and wave.ndim==1 and len(wave)>=.3*ext.SR, 'Unsupported DEV waveform; no replacement')
        torch.cuda.synchronize();start=time.monotonic()
        a,q,texts=front.acoustic([wave]); t=front.text(texts)
        torch.cuda.synchronize();elapsed.append(time.monotonic()-start)
        require(a.shape==(1,7,1024) and t.shape==(1,768) and q.shape==(1,4) and a.dtype==t.dtype==np.float16 and q.dtype==np.float32 and all(np.isfinite(x).all() for x in (a,t,q)), 'Reference feature contract mismatch')
        text=texts[0];require(bool(text.strip()),'Selected DEV transcript now empty; no sample substitution')
        multi=predict(a,t,q,True);missing=predict(a,np.zeros_like(t),np.zeros_like(q),False)
        require(missing['probs_audio']==missing['probs_cal'] and missing['probs_text'] is None and missing['gate_beta']==0.0,'Research fallback not exact')
        cases.append(dict(id=r['id'],audioSha256=r['audioSha256'],waveSha256=hashlib.sha256(np.ascontiguousarray(wave).tobytes()).hexdigest(),text=text,asr_conf=float(q[0,0]),low_conf_ratio=float(q[0,1]),asr_log_word_count=float(q[0,2]),log_duration=float(q[0,3]),multimodal=multi,audio_only=missing))
        aa.append(a[0]);tt.append(t[0]);qq.append(q[0]);print(f'Reference DEV {i+1}/20: extracted and predicted',flush=True)
    np.savez(out/'reference-features.npz',a=np.array(aa),t=np.array(tt),q=np.array(qq))
    ref=dict(schema=2,bundleSha256=EXPECTED_BUNDLE,researchCommit=commit,referenceImplementationSha256=source_digest(),researchSourceSha256=SOURCE_HASHES,splitManifestSha256=manifest_hash,cacheItemsSha256=cache_hash,runtimeVersions=versions(),featuresSha256=digest(out/'reference-features.npz'),referenceFrontendSeconds=elapsed,cases=cases)
    for name,obj in [('dev-manifest.json',allow),('reference.json',ref)]:
        with (out/name).open('x') as f:json.dump(obj,f,ensure_ascii=False,allow_nan=False,indent=2)
    print('INDEPENDENT DEV REFERENCE: COMPLETE (20/20, no TEST audio, no refit)',flush=True)

if __name__=='__main__':main()
