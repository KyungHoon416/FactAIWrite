"""Independent surface audit and reproducible comparative editorial benchmark.
No authorship scoring. References are developer-authored, not human ratings.
This evaluator never calls the engine's semantic validator to calculate metrics.
"""
import argparse
import hashlib
import json
import random
import re
from collections import Counter
from pathlib import Path
from .semantic import reconstruct_semantic
from .neural import reconstruct_neural, Ranker, MODEL

ROOT=Path(__file__).resolve().parents[1]
BENCH=ROOT/'data/quality_benchmark.jsonl'
NUM=re.compile(r'(?<![0-9])[-+−]?\d+(?:[,.]\d+)*(?:[ \t]*(?:억원|만원|원|%|년|월|일|명|건|개))?')
URL=re.compile(r'https?://[^\s<>"\']+')
QUOTE=re.compile(r'"[^"\n]*"|“[^”\n]*”')
PARA=re.compile(r'\n[ \t]*\n+')


def audit(source,output,required=(),protected=()):
    checks={
        'numbers':NUM.findall(source)==NUM.findall(output),
        'urls':URL.findall(source)==URL.findall(output),
        'quotes':QUOTE.findall(source)==QUOTE.findall(output),
        'paragraph_breaks':PARA.findall(source)==PARA.findall(output),
        'required_spans':all(output.count(s)>=source.count(s)>0 for s in required),
        'protected_spans':all(output.count(s)==source.count(s)>0 for s in protected),
    }
    return {'checks':checks,'passed':all(checks.values()),'failed':[k for k,v in checks.items() if not v]}


def load_benchmark(path=BENCH):
    rows=[json.loads(s) for s in Path(path).read_text(encoding='utf-8').splitlines() if s.strip()]
    ids=set(); sources=set()
    for r in rows:
        if not isinstance(r['source'],str) or not r['source'].strip() or r['id'] in ids or r['source'] in sources:
            raise ValueError('empty source or duplicate ID/source')
        ids.add(r['id']); sources.add(r['source'])
        for key in ('required','protected'):
            if any(not isinstance(x,str) or not x or x not in r['source'] for x in r[key]): raise ValueError('invalid annotated span')
        if r['reference'] is not None and not audit(r['source'],r['reference'],r['required'],r['protected'])['passed']:
            raise ValueError('reference violates audit: '+r['id'])
    if not rows: raise ValueError('empty benchmark')
    return rows


def leakage(rows,paths):
    known=set()
    for p in paths:
        for line in Path(p).read_text(encoding='utf-8').splitlines():
            if line.strip():
                d=json.loads(line); known.add(d['original'])
                for key in ('preferred','other'):
                    if isinstance(d.get(key),str): known.add(d[key])
    return [r['id'] for r in rows if r['source'] in known or (r['reference'] is not None and r['reference'] in known)]


def evaluate(rows, engines):
    details=[]
    for r in rows:
        results={}
        for name,run in engines.items():
            result=run(r['source']); output=result['output']
            report=audit(r['source'],output,r['required'],r['protected'])
            results[name]={'output':output,'changed':output!=r['source'],'reference_match':None if r['reference'] is None else output==r['reference'],**report}
        details.append({**r,'results':results})
    def summarize(items,name):
        rr=[r['results'][name] for r in items]; refs=[r for r in rr if r['reference_match'] is not None]; changed=[r for r in rr if r['changed']]
        return {'n':len(rr),'changed':len(changed),'reference_n':len(refs),'reference_matches':sum(r['reference_match'] for r in refs),'reference_changed':sum(r['changed'] for r in refs),'audit_pass':sum(r['passed'] for r in rr),'changed_audit_pass':sum(r['passed'] for r in changed),'audit_failures':dict(Counter(k for r in rr for k in r['failed']))}
    groups=sorted({r['group'] for r in rows})
    return {'summary':{n:summarize(details,n) for n in engines},'by_group':{g:{n:summarize([r for r in details if r['group']==g],n) for n in engines} for g in groups},'cases':details}


def blind_review(report,seed=91):
    rng=random.Random(seed); questions=[]; key=[]
    for r in report['cases']:
        options=list(r['results']); rng.shuffle(options)
        questions.append({'id':r['id'],'original':r['source'],'options':{'A':r['results'][options[0]]['output'],'B':r['results'][options[1]]['output']},'preferred':None,'meaning_preserved':{'A':None,'B':None},'notes':''})
        key.append({'id':r['id'],'A':options[0],'B':options[1]})
    return questions,key


def main():
    p=argparse.ArgumentParser(description=__doc__); p.add_argument('--benchmark',type=Path,default=BENCH); p.add_argument('--model',type=Path,default=MODEL); p.add_argument('--output-dir',type=Path,default=ROOT); a=p.parse_args()
    rows=load_benchmark(a.benchmark); overlaps=leakage(rows,[ROOT/'data'/f for f in ('preferences.jsonl','editorial_train.jsonl','editorial_holdout.jsonl')])
    if overlaps: p.error('exact source/reference leakage: '+','.join(overlaps))
    model=Ranker.load(a.model)
    report=evaluate(rows,{'v0.7':reconstruct_semantic,'v0.8':lambda s:reconstruct_neural(s,model=model)})
    report.update({'version':'0.9','benchmark_sha256':hashlib.sha256(a.benchmark.read_bytes()).hexdigest(),'model_sha256':hashlib.sha256(a.model.read_bytes()).hexdigest(),'exact_overlap_ids':overlaps,'provenance':'developer-authored benchmark; independent audit implementation, not external human validation; overlapping grammar families','semantic_accuracy_measured':False,'human_evaluation_completed':False})
    questions,key=blind_review(report); a.output_dir.mkdir(parents=True,exist_ok=True)
    for name,value in [('QUALITY_RESULTS.json',report),('BLIND_REVIEW.json',questions),('BLIND_REVIEW_KEY.json',key)]:
        (a.output_dir/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report['summary'],ensure_ascii=False,indent=2))
if __name__=='__main__':main()
