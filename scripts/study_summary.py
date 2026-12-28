#!/usr/bin/env python3
"""Aggregate the three QA study conditions, keeping cohorts and unpaired calls separate."""
import argparse
import csv
import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path

FIELDS = {
    **dict.fromkeys(('open','need','solution','closing'), {'pass','miss','na','unclear'}),
    'op': {'compliant','minor_issue','violation','inconclusive'},
    'emo': {'confirmed_calm','customer_frustrated','escalated_risk','inconclusive'},
    'outcome': {'resolved','pending','unresolved','unclear'},
}

def check(ok, message):
    if not ok:
        raise ValueError(message)

def validate(row):
    check(row['schema']=='isemotalk.trial.v1' and row['arm'] in ('A','B','C'), 'Unknown condition or format')
    check(re.fullmatch(r'[\w-]{1,80}', row['callId'],re.ASCII) and re.fullmatch(r'\w{1,24}',row['rater'],re.ASCII), 'Use coded identifiers')
    check(row['provenance'] in ('real','mock','imported',None), 'Unknown provenance')
    for k in ('seconds','firstMarkerSeconds','heardSeconds','duration','evidenceAt'):
        x=row[k]
        check(type(x) in (int,float) and math.isfinite(x) and x>=0,'Invalid '+k)
    check(0 < row['duration'] and row['heardSeconds']<=row['duration']+.02 and row['evidenceAt']<=row['duration']+.02,'Audio timeline mismatch')
    check(row['arm']!='A' or row['heardSeconds']>0, 'Audio-only trial requires playback')
    check(row['seconds']>0 and row['firstMarkerSeconds']<=row['seconds']+.02, 'Timing mismatch')
    check(all(row['answers'][k] in allowed for k,allowed in FIELDS.items()),'Invalid verdict')

def read_gold(path):
    refs={}
    if path:
        with path.open(encoding='utf-8-sig',newline='') as f:
            for r in csv.DictReader(f):
                check(r['callId'] not in refs,'Duplicate reference')
                check(all(r[k] in allowed for k,allowed in FIELDS.items()),'Invalid reference')
                refs[r['callId']]=r
    return refs

def mid(values):
    xs=list(values)
    return round(statistics.median(xs),3) if xs else None

def summarize(rows,refs):
    seen=set()
    grouped=defaultdict(list)
    for row in rows:
        validate(row)
        key=(row['callId'],row['rater'])
        check(key not in seen, 'Repeated rater/call. Check assignment and duplicate downloads: '+str(key))
        seen.add(key)
        grouped[row['provenance'] or 'unknown'].append(row)
    result={}
    for cohort,xs in sorted(grouped.items()):
        bycall=defaultdict(lambda:defaultdict(list))
        for x in xs:
            bycall[x['callId']][x['arm']].append(x)
        complete=[]
        for key,arms in bycall.items():
            check(len({x['duration'] for group in arms.values() for x in group})==1,'Duration changed for '+key)
            if len(arms)==3:
                complete.append(arms)
        stats={}
        for arm in 'ABC':
            assigned=[x for x in xs if x['arm']==arm]
            comparable=[x for g in complete for x in g[arm]]
            scored=[(x['answers'],refs[x['callId']]) for x in comparable if x['callId'] in refs]
            acc={k: round(sum(a[k]==b[k] for a,b in scored)/len(scored),4) if scored else None for k in FIELDS}
            positive=[a for a,b in scored if b['op']=='violation']
            false_negative=sum(a['op']!='violation' for a in positive)
            stats[arm]=dict(total=len(assigned),matched_trials=len(comparable),
                reviewers=len(set(x['rater'] for x in comparable)),
                median_seconds=mid(x['seconds'] for x in comparable),
                median_first_marker_seconds=mid(x['firstMarkerSeconds'] for x in comparable),
                median_played_fraction=mid(x['heardSeconds']/x['duration'] for x in comparable),
                reference_n=len(scored),agreement_by_field=acc,
                reference_violations=len(positive),missed_violations=false_negative if positive else None,
                missed_violation_rate=round(false_negative/len(positive),4) if positive else None)
        def delta(arm):
            return mid(statistics.median(x['seconds'] for x in g['C'])-statistics.median(x['seconds'] for x in g[arm]) for g in complete)
        result[cohort]=dict(calls=len(bycall),matched_calls=len(complete),unmatched_calls=len(bycall)-len(complete),
          median_paired_seconds_C_minus_A=delta('A'),median_paired_seconds_C_minus_B=delta('B'),arms=stats)
    return result

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory',type=Path,help='Directory of trial-*.json downloads from one fixed snapshot')
    cli.add_argument('--gold',type=Path,help='Independent CSV with callId and the seven fields in gold-template.csv')
    ns=cli.parse_args()
    try:
        paths=sorted(ns.directory.glob('trial-*.json'))
        check(paths,'No trial-*.json downloads')
        print(json.dumps(summarize([json.loads(p.read_bytes()) for p in paths],read_gold(ns.gold)),ensure_ascii=False,indent=2))
    except (ValueError,TypeError,KeyError,OSError) as e:
        cli.error(str(e))
