"""HWT 1.0: conservative editorial engine with auditable local candidates.
Rules provide bounded evidence, never proof of full semantic equivalence.
"""
from dataclasses import asdict
from pathlib import Path
import re
from . import syntax
from .discourse import analyze as discourse_analyze
from .dynamic import GENRES
from .engine import CONTEXTS
from .neural import Ranker, read_rows, reconstruct_neural
from .semantic import compare_semantics, signature, STRATEGY
from .reconstruction import PROTECTED, RISK
from .quality import audit
from .generative import generate as graph_generate
from .document_context import analyze_context, context_audit, linked_candidate

ROOT = Path(__file__).resolve().parents[1]
VERSION = '5.0.0'
MAX_CHARS = 20000
# Explicitly bounded additional object vocabulary; no global synonym substitutions.
NOUNS = ('정산 내역','결제 내역','환불 내역','입금 내역','거래 내역','신청서','신청 내역','접수 내역','신청 목록')
TIME = r'내일|오늘|다음 주|이번 주|[0-9]{4}년'
TASK = re.compile(rf'(?P<time>{TIME}) (?P<object>{"|".join(NOUNS)}) (?P<action>검토|확인|분석|점검)(?P<particle>을|를) 진행(?P<ending>하겠습니다|할 예정입니다)\.')
STRATEGY_NEED = re.compile(r'(?P<target>시장 경쟁력|서비스 경쟁력) 강화를 위한 (?P<quality>효과적인 )?전략 수립이 필요합니다\.')


def validate_text(text):
    if not isinstance(text,str) or not text.strip() or len(text)>MAX_CHARS:
        raise ValueError(f'text must contain 1–{MAX_CHARS} characters')


def new_candidates(text):
    """Generate constrained candidates with immutable object/action/time slots."""
    if PROTECTED.search(text) or RISK.search(text): return []
    m=TASK.fullmatch(text)
    result=[]
    if m and syntax.particle(m['action'])==m['particle']:
        d=m.groupdict(); obj=d['object']+syntax.particle(d['object']); prefix=d['time']; action=d['action']; end=d['ending']
        result.append((f'{prefix} {obj} {action}{end}.','bounded_task'))
        if end=='할 예정입니다':
            time=prefix+'에' if prefix in ('다음 주','이번 주') else prefix
            result.append((f'{time} {obj} {action}할 계획입니다.','bounded_plan_paraphrase'))
    m=STRATEGY_NEED.fullmatch(text)
    if m:
        result.append((f"{m['target']}을 높이기 위한 {m['quality'] or ''}전략 수립이 필요합니다.",'bounded_strategy'))
    return result


def verify(source,candidate,genre='auto'):
    validate_text(source); validate_text(candidate)
    surface=audit(source,candidate)
    same=signature(source)==signature(candidate)
    if not surface['passed'] or not same:
        return {'status':'mismatch','accepted':False,'rule':'surface_invariants','audit':surface,'semantic_equivalence_verified':False}
    for text,rule in new_candidates(source):
        if text==candidate:
            return {'status':'rule_supported','accepted':True,'rule':rule,'audit':surface,'semantic_equivalence_verified':False}
    for item in graph_generate(source):
        if item['candidate']==candidate and item['policy']=='review':
            return {'status':'unknown','accepted':False,'rule':item['rule'],'audit':surface,'semantic_equivalence_verified':False}
        if item['candidate']==candidate and item['policy']=='auto':
            return {'status':'rule_supported','accepted':True,'rule':item['rule'],'audit':surface,'semantic_equivalence_verified':False}
    e=compare_semantics(source,candidate,genre=genre)
    return {**e.to_dict(),'audit':surface}


class HWT:
    def __init__(self,model=None):
        self.model=Ranker.load() if model is None else model
        self.feedback=read_rows(ROOT/'data/preferences_v10.jsonl')
        self.preferences={r['original']:r for r in self.feedback}
        # Only transfer the preferred rule within its audited grammar family.
        self.rule_votes={}
        for r in self.feedback:
            if r['policy']=='bounded_rewrite':
                for c,rule in new_candidates(r['original']):
                    if c==r['preferred'] and verify(r['original'],c)['accepted']:
                        self.rule_votes[rule]=self.rule_votes.get(rule,0)+1

    def profile(self):
        return {'version':VERSION,'historic_user_examples':len(read_rows(ROOT/'data/preferences.jsonl')),
                'new_user_examples':len(self.feedback),'rule_votes':dict(self.rule_votes),'neural_weights_retrained':False,
                'review_only_examples':sum(r['policy']=='review_only' for r in self.feedback)}

    def analyze(self,text, morphology_backend='auto'):
        from .korean_nlp import analyze_document
        validate_text(text); units,relations=discourse_analyze(text)
        return {'version':VERSION,'characters':len(text),'units':[dict(asdict(u),syntax=syntax.parse_sentence(u.text)) for u in units],
                'relations':[asdict(r) for r in relations],'backend':'bounded_slot_grammar',
                'korean_nlp':analyze_document(text,morphology_backend),'document_context':analyze_context(text)}

    def transform(self,text,context='neutral',genre='auto', *, personal_score=None):
        validate_text(text)
        if context not in CONTEXTS or genre not in GENRES: raise ValueError('unsupported context or genre')
        base=reconstruct_neural(text,context,genre=genre,model=self.model)
        units,_=discourse_analyze(text); pieces=[]; edits=[]; reports=[]; reviews=[]; cursor=0
        for u,r in zip(units,base['units']):
            linked=linked_candidate(text,units[u.id-1] if u.id else None,u)
            s=u.text; pool=[(c['candidate'],None) for c in r['candidates'] if c['accepted']]
            generated=graph_generate(s) if not u.protected else []
            if not u.protected: pool+=new_candidates(s)
            pool += [(g['candidate'],g['rule']) for g in generated if g['policy']=='auto']
            if linked: pool.append((linked['candidate'],linked['rule']))
            pool=list(dict.fromkeys([*pool,(s,None)])); candidates={}
            for c,rule in pool:
                if u.protected and c!=s: continue
                e=verify(s,c,genre)
                if linked and rule==linked['rule'] and c==linked['candidate']:
                    e={'status':'rule_supported','accepted':True,'rule':rule,'audit':audit(s,c),'source_unit':linked['source_unit'],'semantic_equivalence_verified':False}
                if not e['accepted']: continue
                bonus=self.rule_votes.get(rule,0) if rule else 0
                if rule in ('graph_nominal_object','graph_explicit_sequence','context_linked_plan'): bonus=1
                # Lexicographic rule preference: bounded user preference takes priority over old ranker.
                score=(personal_score(s,c) if personal_score is not None else 0., bonus, int(rule=='bounded_plan_paraphrase' and bonus>0), self.model.score(s,c), c==s)
                if c not in candidates or score>candidates[c][0]: candidates[c]=(score,e)
            best=max(candidates,key=lambda c:candidates[c][0]); evidence=candidates[best][1]
            if best!=s:
                pieces.extend((text[cursor:u.start],best)); cursor=u.end
                edits.append({'start':u.start,'end':u.end,'original':s,'output':best,'evidence':evidence})
            reports.append({'unit':u.id,'selected':best,'protected':u.protected,'candidate_count':len(candidates),'graph_candidates':[{k:g[k] for k in ('candidate','rule','policy')} for g in generated],'context_candidate':linked})
            for g in generated:
                if g['policy']=='review':
                    reviews.append({'start':u.start,'end':u.end,'original':s,'suggestion':g['candidate'],'reason':g['reason'],'applied':False})
            row=self.preferences.get(s)
            if row and row['policy']=='review_only' and not u.protected:
                reviews.append({'start':u.start,'end':u.end,'original':s,'suggestion':row['preferred'],'reason':'명시적 주체와 인과 연결 표현 생략; 사용자 확인 필요','applied':False})
        pieces.append(text[cursor:]); output=''.join(pieces); checks=audit(text,output)
        context_check=context_audit(text,output)
        rollback=not checks['passed'] or signature(text)!=signature(output) or not context_check['passed']
        if rollback:
            output=text; edits=[]
            for report,u in zip(reports,units): report['selected']=u.text
        return {'version':VERSION,'original':text,'output':output,'changed':text!=output,'edits':edits,'units':reports,'review_suggestions':reviews,
                'surface_audit':audit(text,output),'document_context_audit':context_audit(text,output),'attempted_context_audit':context_check,'rolled_back':rollback,'semantic_equivalence_verified':False,'external_api_calls':0}

    def evaluate(self,source,candidate,required=(),protected=()):
        validate_text(source); validate_text(candidate)
        return {'version':VERSION,'surface_audit':audit(source,candidate,required,protected),'verification':verify(source,candidate),'human_quality_measured':False}
