"""Bounded Korean predicate/argument parser and structural comparison.
Not a trained dependency parser, not semantic entailment. Unknown forms abstain.
"""
from dataclasses import dataclass, asdict
import re
from .discourse import analyze, morphology
from .reconstruction import facts, PROTECTED, RISK

ACTIONS = ('검토','확인','분석','점검','정리','수립','개선','강화','공유','보고','작성','조사','협의','수정','비교','테스트','제출','등록')
ACT = '|'.join(ACTIONS)
# Surface endings are not interchangeable: retain them in frame comparison.
END = r'하겠습니다|할 예정입니다|할 계획입니다|했습니다|합니다|했다|한다'
FUTURE = r'하겠습니다|할 예정입니다|할 계획입니다'
NP = r'[가-힣A-Za-z0-9]+(?: [가-힣A-Za-z0-9]+){0,5}'
SUBJECT = r'저는|제가|우리는|우리가|(?:[가-힣]{2,15})(?:은|는|이|가)'
TIME = r'오늘|내일|어제|다음 주|이번 주|지난주|[0-9]{4}년|[0-9]{1,2}월 [0-9]{1,2}일'
PREFIX = rf'(?:(?P<subject>{SUBJECT}) )?(?:(?P<time>{TIME}) )?(?:(?P<goal>{NP})(?P<gp>을|를) (?P<goal_action>{ACT})하기 위해 )?(?:(?P<basis>{NP})(?P<bp>을|를) 기반으로 )?'
DIRECT = re.compile(rf'{PREFIX}(?P<object>{NP})(?P<op>을|를) (?P<action>{ACT})(?P<ending>{END})\.')
NOMINAL = re.compile(rf'{PREFIX}(?P<object>{NP}) (?P<action>{ACT})(?P<ap>을|를) 진행(?P<ending>{FUTURE})\.')
# Deliberately block complex scope; an apparently noun-like slot can be a clause.
COMPLEX = re.compile(r'(?<!\S)(?:및|또는|혹은|각각|모두|일부|만|조차|마저|약|최소|최대|이상|이하|이미|아직|직접|별도로|함께|추가로|반드시|먼저|이후|따로|대해|대한|위한|관한|따른|그리고|그러나|하지만|따라서)(?!\S)|(?:[가-힣]+(?:한|하는|했던|하던|되는|된|할|하고|하며|해서|하여|했다|한다|입니다|습니다|있는|없는|보다|까지|부터|에게|께서|에서|으로|로서|로써|뿐|마다))(?!\S)')
# Restrict nominal rewrite to a small domain of head nouns. Parsing is still heuristic.
HEADS = {'자료','데이터','보고서','문서','안건','결과','계약서','전략','계획','정책','업무','서비스','프로세스','내용','현황','일정','기능','테스트','설문','지표','예산','매출','비용','기준','요청','제안서','기획안','성과','시스템','화면','오류','경쟁력','효율','방안','시장','정보','사용자','고객','제품','프로젝트','절차','모델','품질','대상','수치'}

@dataclass(frozen=True)
class Frame:
    subject: str | None
    time: str | None
    purpose_object: str | None
    purpose_action: str | None
    basis: str | None
    object: str
    action: str
    ending: str


def particle(noun):
    if not noun or not ('가' <= noun[-1] <= '힣'): return None
    return '을' if (ord(noun[-1])-0xAC00)%28 else '를'


def valid_np(noun):
    if not noun: return True
    words=noun.split()
    if COMPLEX.search(noun): return False
    if any(w.endswith(('만','까지','부터','조차','마저','별로','씩','적으로','하게','히','없이')) for w in words): return False
    # Avoid swallowing an unrecognized subject, object or adverb into a noun phrase.
    if any(w.endswith(('은','는','이','가','을','를','도','만','에','의')) for w in words[:-1] if not w.endswith('의')): return False
    return True


def parse_sentence(sentence):
    if not isinstance(sentence,str): raise TypeError('sentence must be str')
    if PROTECTED.search(sentence) or RISK.search(sentence):
        return {'status':'protected','frame':None,'edges':[]}
    for kind,pattern in [('direct',DIRECT),('nominal_progress',NOMINAL)]:
        m=pattern.fullmatch(sentence)
        if not m: continue
        d=m.groupdict()
        if not all(valid_np(d.get(k)) for k in ('object','goal','basis')): continue
        if any(d.get(k) and particle(d[k])!=d[p] for k,p in [('goal','gp'),('basis','bp')]): continue
        if kind=='direct' and particle(d['object'])!=d['op']: continue
        if kind=='nominal_progress' and (particle(d['action'])!=d['ap'] or d['object'].split()[-1] not in HEADS or not particle(d['object'])): continue
        frame=Frame(d['subject'],d['time'],d['goal'],d['goal_action'],d['basis'],d['object'],d['action'],d['ending'])
        spans=[]
        for field,role in [('subject','subject_or_topic'),('time','time'),('goal','purpose_object'),('goal_action','purpose_predicate'),('basis','basis'),('object','object'),('action','predicate'),('ending','ending')]:
            if d.get(field): spans.append({'id':field,'role':role,'text':d[field],'start':m.start(field),'end':m.end(field)})
        edges=[{'head':'action','dependent':s['id'],'relation':s['role']} for s in spans if s['id'] not in ('action','goal')]
        if d['goal']: edges.append({'head':'goal_action','dependent':'goal','relation':'object'})
        return {'status':'parsed','construction':kind,'frame':asdict(frame),'nodes':spans,'edges':edges,'subject_explicit':bool(d['subject']),'backend':'bounded_slot_grammar'}
    return {'status':'unsupported','frame':None,'edges':[]}


def compare(source,candidate):
    a,b=parse_sentence(source),parse_sentence(candidate)
    differences=[]
    if a['frame'] is not None and b['frame'] is not None:
        differences=[k for k,v in a['frame'].items() if v!=b['frame'][k]]
    same_facts=facts(source)==facts(candidate)
    match=a['frame'] is not None and b['frame'] is not None and not differences and same_facts
    return {'status':'frame_match' if match else 'frame_mismatch' if a['frame'] is not None and b['frame'] is not None else 'unverified', 'differences':differences,'surface_facts_preserved':same_facts,'semantic_equivalence_verified':False}


def propose(sentence):
    parsed=parse_sentence(sentence)
    if parsed.get('construction')!='nominal_progress': return sentence,parsed,None
    m=NOMINAL.fullmatch(sentence); d=m.groupdict()
    prefix=sentence[:m.start('object')]
    candidate=f"{prefix}{d['object']}{particle(d['object'])} {d['action']}{d['ending']}."
    check=compare(sentence,candidate)
    if check['status']!='frame_match': return sentence,parsed,check
    return candidate,parsed,check


def reconstruct_syntax(text, *, apply_edits=False, morph=False):
    """Structural report; rewriting opt-in. Only edits supported by both parses."""
    units,_=analyze(text); parts=[]; cursor=0; edits=[]; report=[]
    for unit in units:
        candidate,parsed,check=propose(unit.text) if not unit.protected else (unit.text,{'status':'protected','frame':None,'edges':[]},None)
        report.append({'unit':unit.id,'start':unit.start,'end':unit.end,'original':unit.text,'analysis':parsed,'candidate':candidate,'comparison':check})
        if apply_edits and candidate!=unit.text:
            parts.extend((text[cursor:unit.start],candidate)); cursor=unit.end
            edits.append({'start':unit.start,'end':unit.end,'original':unit.text,'output':candidate,'status':'frame_match_review_nuance'})
    parts.append(text[cursor:]); output=''.join(parts)
    if facts(text)!=facts(output): output=text; edits=[]
    return {'version':'0.6','original':text,'output':output,'syntax_units':report,'edits':edits,'morphology':morphology(text,morph),'surface_facts_preserved':facts(text)==facts(output),'semantic_equivalence_verified':False,'apply_edits':apply_edits}
