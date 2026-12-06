"""v5 prototype: bounded candidate lattice, learned ranking, local evidence and document transaction.
No general entailment or free-form generation claim. All changes require user selection.
"""
import re,json,hashlib,math
from collections import Counter
from .style_core import GENRES,PROSE,SCOPE,candidates,invariants
from .document_editor import protected_spans,units,compose,source_hash,document_context
from .reconstruction import PROTECTED,RISK
from .quality import audit,NUM
from .unified import VERSION,validate_text
from .structural_semantic import structural_compare
from .editorial_rank import load_ranker
from .document_context import analyze_context,context_audit
from functools import lru_cache

@lru_cache(maxsize=1)
def load_generator():
    from .pointer_editor import PointerEditor
    from .train_style_generator_v50 import MODEL
    return PointerEditor.load(MODEL)
# Closed lexical mappings preserve tense and speech register; not arbitrary synonyms.
LEX=(
('experience',r'(?<![가-힣])실무 경험을 축적했습니다(?=\.)','실무 경험을 쌓았습니다'),
('goal',r'(?<![가-힣])것을 목표로 하고 있습니다(?=\.)','것이 목표입니다'),
('direct_role',r'(?<![가-힣])역할을 수행하고 싶습니다(?=\.)','역할을 맡고 싶습니다'),
('cooperation',r'(?<![가-힣])협력하여(?= )','협력해'),
('review_result',r'(?<![가-힣])검토 결과를 토대로(?= )','검토 결과를 바탕으로'),
('experience_based',r'(?<![가-힣])경험을 기반으로(?= )','경험을 바탕으로'),
('planning_stage',r'(?<![가-힣])기획 단계에서(?= )','기획할 때'),
('request_delivery',r'(?<![가-힣])요청 사항을 전달하도록 하겠습니다(?=\.)','요청 사항을 전달하겠습니다'),
('sharing',r'(?<![가-힣])공유하고자 합니다(?=\.)','공유하려고 합니다'),
('keep',r'(?<![가-힣])유지하는 것을 중요하게 생각합니다(?=\.)','유지하는 일을 중요하게 여깁니다'),
('reviewing',r'(?<![가-힣])검토를 실시했습니다(?=\.)','검토했습니다'),
)
NOUN=r'[가-힣]+(?: [가-힣]+){0,4}'
NOMINAL=re.compile(rf'(?P<noun>{NOUN})에 대한 (?P<verb>검토|확인|분석|점검|정리|조사)(?:을|를) 진행(?P<end>했습니다|합니다|하겠습니다|할 예정입니다)\.')
REORDER=re.compile(rf'(?P<subject>담당자는|팀장은|연구자는) (?P<time>오늘|어제|내일) (?P<rest>{NOUN}(?:을|를) (?:확인|검토|정리)(?:했습니다|합니다|하겠습니다))\.')
# Strict full-frame grammar only. Refuse risky and protected clauses.
def particle(s): return '을' if (ord(s[-1])-0xac00)%28 else '를'
def propose(s,genre,allow_structure):
    if PROTECTED.search(s) or SCOPE.search(s):return []
    out=[c for c in candidates(s,genre,allow_structure) if not (c['rule']=='direct_predicate' and '에 대한 ' in s[:c['start']])]
    def add(a,b,v,rule,structure=False):
        if v==s[a:b]:return
        x=s[:a]+v+s[b:];checks=invariants(s,x)
        if all(checks.values()):out.append(dict(start=a,end=b,original=s[a:b],replacement=v,rule=rule,reason='제한된 문맥 편집: '+rule,priority=2,structure=structure,checks=checks))
    if genre in PROSE:
        for rule,pat,repl in LEX:
            for m in re.finditer(pat,s):
                if rule=='reviewing' and m.start()>0 and not re.search(r'(?:을|를) $',s[:m.start()]):continue
                add(m.start(),m.end(),repl,rule)
    if not RISK.search(s):
        m=re.fullmatch(r'(?P<noun>'+NOUN+r') 검토를 실시했습니다\.',s)
        if m and not re.search(r'(?:은|는|이|가|을|를|에게|에서|의|도) ',m['noun']):add(0,len(s),m['noun']+particle(m['noun'])+' 검토했습니다.','review_frame',True)
        m=NOMINAL.fullmatch(s)
        if m and not re.search(r'(?:은|는|이|가|을|를|에게|에서|의|도) ',m['noun']):
            # Match the actual nominal particle, not an invalid source construction.
            if m['verb']+particle(m['verb'])+' 진행' in s:
                add(0,len(s),m['noun']+particle(m['noun'])+' '+m['verb']+m['end']+'.','nominal_frame',True)
        if allow_structure and genre in PROSE:
            m=REORDER.fullmatch(s)
            if m:add(0,len(s),m['time']+' '+m['subject']+' '+m['rest']+'.','time_fronting',True)
    return sorted(out,key=lambda c:(c['start'],c['end'],c['rule']))

def pair_evidence(a,b,edits,required=()):
    checks=invariants(a,b);checks['protected_count']=audit(a,b,protected=required)['passed']
    # Verify source-bound patch and inverse restoration; not bidirectional NLI.
    try:
        output,mapped=compose(a,edits)
        inverse=[dict(start=e['preview_start'],end=e['preview_end'],original=e['replacement'],replacement=e['original']) for e in mapped]
        restored,_=compose(b,inverse)
        checks['forward_patch']=output==b;checks['reverse_patch']=restored==a
    except ValueError:checks['forward_patch']=checks['reverse_patch']=False
    if len(a)<=180 and len(b)<=180 and not re.search(r'[\r\n]',a+b):
        checks['no_structural_warning']=structural_compare(a,b)['status']!='structural_warning'
    return checks

def memory(text,rows,required):
    ctx=document_context(text,rows); paragraphs={}; terms=Counter(); links=[]
    for u in rows:
        terms.update(w for w in re.findall(r'[가-힣A-Za-z]{3,}',u['text']))
        paragraphs.setdefault(u['paragraph'],[]).append(u['id'])
        m=re.match(r'(이후|또한|특히|따라서|그러나|다만|앞으로는|이 과정에서)(?: |,)',u['text'])
        if m and u['id']>0:links.append(dict(previous=u['id']-1,current=u['id'],cue=m[1],inferred=False))
    return {**ctx,'paragraph_units':paragraphs,'surface_terms':[{'text':x,'count':n} for x,n in terms.most_common(30) if n>1], 'explicit_discourse_cues':links,'required_counts':{x:text.count(x) for x in required},'contextual_entity_resolution':False,'reference_and_mention_analysis':analyze_context(text)}

def lattice(s,choices,ranker,genre,required,generated=None):
    # Non-overlapping combinations; bounded beam. Reward only ranks known edits, never licenses them.
    beam=[(0.,[])]; scored=[]
    for c in choices[:40]:
        b=s[:c['start']]+c['replacement']+s[c['end']:]
        if any(x in c['original'] and x not in c['replacement'] for x in required):continue
        if not all(pair_evidence(s,b,[c],[x for x in required if x in s]).values()):continue
        score=ranker.score(s,b,genre)
        # Rule priority is primary. Learned score ranks equally supported alternatives; no threshold as calibration unavailable.
        weight=c['priority']+score
        scored.append({**c,'rank_score':score})
        beam=sorted(beam+[(v+weight,p+[{**c,'rank_score':score}]) for v,p in beam if all(c['start']>=e['end'] or c['end']<=e['start'] for e in p)],key=lambda z:(-z[0],len(z[1]),tuple(e['rule'] for e in z[1])))[:12]
    for _,p in sorted(beam,key=lambda z:-(z[0]+(.25 if generated is not None and compose(s,z[1])[0]==generated else 0))):
        b,_=compose(s,p)
        if all(pair_evidence(s,b,p,[x for x in required if x in s]).values()):return p,len(scored)
    return [],len(scored)

def review(text,genre='resume',allow_structure=False,required=(),use_router=False,use_generator=False,ranker=None):
    validate_text(text)
    if genre not in GENRES or len(required)>100 or any(not isinstance(x,str) or not x or x not in text for x in required):raise ValueError('invalid genre or required span')
    ranker=ranker or load_ranker();spans,unmatched=protected_spans(text);rows=units(text,spans);digest=source_hash(text);edits=[];calls=0;count=0;gen_calls=0;gen_matches=0
    for u in rows:
        s=u['text'];u['status']='unchanged'
        if u['protected'] or PROTECTED.search(s):u['status']='protected';continue
        if len(s)>600:u['status']='unit_limit';continue
        opts=propose(s,genre,allow_structure)
        if not opts and use_router and len(s)<=180 and calls<50:
            from .edit_router import route
            calls+=1;res=route(s,allow_structure=allow_structure);b=res.get('suggestion')
            if b and res.get('status')=='review_required':opts=[dict(start=0,end=len(s),original=s,replacement=b,rule='legacy_router',reason='기존 검증 제안',priority=1,structure=False)]
        generated=None
        if opts and use_generator and len(s)<=180 and gen_calls<12:
            gen_calls+=1;g=load_generator().generate(s)
            if g['terminated']:generated=g['candidate']
        chosen,n=lattice(s,opts,ranker,genre,required,generated);count+=n
        if generated is not None and compose(s,chosen)[0]==generated:gen_matches+=1
        if chosen:u['status']='review_required'
        for c in chosen:
            e={**c,'start':c['start']+u['start'],'end':c['end']+u['start'],'unit':u['id'],'paragraph':u['paragraph']}
            e['id']=hashlib.sha256(json.dumps([VERSION,digest,genre,allow_structure,use_router,use_generator,list(required),e['start'],e['end'],e['original'],e['replacement'],e['rule']],ensure_ascii=False).encode()).hexdigest()[:24];edits.append(e)
    preview,edits=compose(text,edits);checks=pair_evidence(text,preview,edits,required);checks['discourse_markers']=context_audit(text,preview)['passed'];rollback=not all(checks.values())
    return dict(version=VERSION,original=text,output=text,preview=text if rollback else preview,edits=[] if rollback else edits,units=rows,context=memory(text,rows,required),source_sha256=digest,genre=genre,allow_structure=allow_structure,required=list(required),use_router=use_router,use_generator=use_generator,generator_calls=gen_calls,generator_matches=gen_matches,checks=checks,status='rolled_back' if rollback else 'review_required' if edits else 'unchanged',applied=False,semantic_equivalence_verified=False,external_api_calls=0,offset_unit='unicode_codepoint',candidate_count=count,router_calls=calls,changed_units=0 if rollback else len({e['unit'] for e in edits}),unmatched_delimiter=unmatched)

def accept(text,selected_ids,expected_sha256,genre='resume',allow_structure=False,required=(),use_router=False,use_generator=False):
    if source_hash(text)!=expected_sha256 or len(set(selected_ids))!=len(selected_ids):raise ValueError('stale source or duplicate IDs')
    report=review(text,genre,allow_structure,required,use_router,use_generator);available={e['id']:e for e in report['edits']}
    if any(i not in available for i in selected_ids):raise ValueError('unknown or stale edit ID')
    chosen=[available[i] for i in selected_ids];b,mapped=compose(text,chosen);checks=pair_evidence(text,b,chosen,required);checks['discourse_markers']=context_audit(text,b)['passed']
    # Recheck per-unit subsets as well as entire document.
    for u in report['units']:
        p=[{**e,'start':e['start']-u['start'],'end':e['end']-u['start']} for e in chosen if e['unit']==u['id']]
        if p:
            v,_=compose(u['text'],p)
            if not all(pair_evidence(u['text'],v,p,[x for x in required if x in u['text']]).values()):checks['unit_subset']=False
    ok=all(checks.values());return dict(status='user_selected' if ok else 'rolled_back',output=b if ok else text,edits=mapped if ok else [],checks=checks,applied=ok and bool(mapped),semantic_equivalence_verified=False)
