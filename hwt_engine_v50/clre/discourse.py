"""Document-level analysis and bounded adjacent-clause reconstruction.
Offsets are Python character offsets. No general semantic or dependency parser.
"""
from dataclasses import dataclass, asdict
import re
from .reconstruction import transform_document, facts, PROTECTED, RISK

# Blank lines are paragraph boundaries; sentence separators do not cross lines.
PARAGRAPH_BREAK = re.compile(r'\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*')
SENTENCE = re.compile(r'\S(?:.*?)(?:[.!?](?=[ \t]+|$)|$)', re.M)
CUES = {
    'contrast': ('그러나', '하지만', '반면', '다만'),
    'cause': ('왜냐하면', '그 이유는'),
    'result': ('따라서', '그러므로', '그 결과'),
    'sequence': ('그 후', '이후', '다음으로', '먼저'),
    'addition': ('또한', '아울러'),
    'example': ('예를 들어', '가령'),
}
# Small explicit grammar; object particles and verbs are copied/checked.
FIRST = re.compile(r'(?P<object>[가-힣]+(?: [가-힣]+){0,3})(?P<particle>을|를) (?P<verb>검토|확인|분석|점검|정리)하겠습니다\.')
SECOND = re.compile(r'(?P<verb>검토|확인|분석|점검|정리)한 (?:뒤|후) (?P<object>결과|내용|자료)(?P<particle>을|를) (?P<next>공유|전달|보고)하겠습니다\.')
FOLLOW = re.compile(r'(?P<cue>그 후|이후) (?P<object>결과|내용|자료)(?P<particle>을|를) (?P<next>공유|전달|보고)하도록 하겠습니다\.')
# Limit cross-sentence rewrite to clear task objects rather than arbitrary entities.
TASK_OBJECTS = {'자료','매출 자료','운영 자료','보고서','문서','안건','결과','데이터','설문 자료','테스트 결과','계약서'}

def particle(word):
    return '을' if (ord(word[-1])-0xAC00)%28 else '를'

@dataclass(frozen=True)
class Unit:
    id: int
    paragraph: int
    start: int
    end: int
    text: str
    role: str
    cue: str | None
    protected: bool

@dataclass(frozen=True)
class Relation:
    source: int
    target: int
    kind: str
    evidence: str

@dataclass(frozen=True)
class DocumentEdit:
    start: int
    end: int
    original: str
    output: str
    rule: str
    status: str


def _role(s):
    for kind, cues in CUES.items():
        for cue in cues:
            if s.startswith(cue+' ') or s.startswith(cue+','):
                return kind, cue
    m = SECOND.fullmatch(s)
    if m: return 'sequence', m['verb']+'한 '+('뒤' if '한 뒤 ' in s else '후')
    if re.search(r'(?:하겠습니다|할 예정입니다|할 계획입니다)\.$', s): return 'plan', None
    if re.search(r'(?:필요합니다|필요가 있습니다)\.$', s): return 'requirement', None
    if s.endswith('?'): return 'question', None
    return 'unknown', None


def analyze(text):
    if not isinstance(text,str): raise TypeError('text must be str')
    units=[]; relations=[]; start=0; paragraph=0
    # Treat a quote anywhere as protected because it may span lines/paragraphs.
    quoted=bool(re.search(r'["“”‘’「」『』`]',text))
    boundaries=[(m.start(),m.end()) for m in PARAGRAPH_BREAK.finditer(text)]+[(len(text),len(text))]
    for end,next_start in boundaries:
        block=text[start:end]
        block_protected=quoted or bool(PROTECTED.search(block))
        for m in SENTENCE.finditer(block):
            s=m.group().rstrip(); a=start+m.start(); b=a+len(s)
            if not s: continue
            role,cue=_role(s)
            u=Unit(len(units),paragraph,a,b,s,role,cue,block_protected or bool(RISK.search(s)))
            if units and units[-1].paragraph==paragraph and cue and not u.protected and not units[-1].protected:
                prev=units[-1]
                # Cue marks a possible discourse relation, not a proven logical dependency.
                relations.append(Relation(prev.id,u.id,role,cue))
            units.append(u)
        if block.strip(): paragraph+=1
        start=next_start
    return units,relations


def morphology(text, enabled=False):
    """Optional local Kiwi integration; not required by the core, not used as a rewrite oracle."""
    if not enabled: return {'backend':'disabled','tokens':[]}
    try:
        from kiwipiepy import Kiwi
    except ImportError:
        return {'backend':'unavailable','tokens':[], 'warning':'kiwipiepy is not installed'}
    try:
        tokens=Kiwi().tokenize(text)
        return {'backend':'kiwi','tokens':[{'form':t.form,'tag':t.tag,'start':t.start,'length':t.len} for t in tokens]}
    except Exception as exc:
        return {'backend':'error','tokens':[], 'warning':type(exc).__name__}


def _apply(text, edits):
    parts=[]; pos=0
    for e in edits:
        if e.start<pos or text[e.start:e.end]!=e.original: raise ValueError('invalid edit offsets')
        parts.extend((text[pos:e.start],e.output)); pos=e.end
    parts.append(text[pos:]); return ''.join(parts)


def reconstruct_discourse(text, context='neutral', profile=None, genre='auto', allow_reviewed_edits=False, merge_sequences=False, morph=False):
    """Two stages with separately documented offset bases; conservative default."""
    before,links=analyze(text)
    # Stage one uses established sentence engine, but disallows legacy reference deletion
    # unless the user explicitly opts in. Avoid modifying protected paragraph units.
    base=transform_document(text,context,profile,genre,allow_reviewed_edits)
    local=[]
    for e in base.edits:
        if not allow_reviewed_edits and (e.risks or e.status=='reference_review_required'): continue
        if any(u.protected and e.start<u.end and e.end>u.start for u in before): continue
        local.append(e)
    intermediate=_apply(text,local)
    units,relations=analyze(intermediate)
    edits=[]; i=0
    while i+1<len(units):
        a,b=units[i:i+2]; gap=intermediate[a.end:b.start]
        if a.paragraph!=b.paragraph or a.protected or b.protected or not re.fullmatch(r'[ \t]+',gap):
            i+=1; continue
        first=FIRST.fullmatch(a.text); second=SECOND.fullmatch(b.text); follow=FOLLOW.fullmatch(b.text)
        if not first or first['object'] not in TASK_OBJECTS or first['particle']!=particle(first['object']):
            i+=1; continue
        if follow and follow['particle']==particle(follow['object']):
            output=f"{follow['cue']} {follow['object']}{follow['particle']} {follow['next']}하겠습니다."
            edits.append(DocumentEdit(b.start,b.end,b.text,output,'linked_plan_direct_predicate','frame_checked'))
            i+=2; continue
        if merge_sequences and second and first['verb']==second['verb'] and second['particle']==particle(second['object']):
            # Explicit repeated action and commitment; merging may change emphasis/actor scope.
            connector='뒤' if '한 뒤 ' in b.text else '후'
            output=f"{first['object']}{first['particle']} {first['verb']}한 {connector} {second['object']}{second['particle']} {second['next']}하겠습니다."
            edits.append(DocumentEdit(a.start,b.end,intermediate[a.start:b.end],output,'merge_repeated_plan','review_actor_and_emphasis'))
            i+=2; continue
        i+=1
    output=_apply(intermediate,edits)
    if facts(text)!=facts(output):
        output=text; intermediate=text; local=[]; edits=[]
    final_units,final_relations=analyze(output)
    return {'version':'0.5','original':text,'output':output,'intermediate':intermediate,
            'analysis':{'units':[asdict(x) for x in before],'relations':[asdict(x) for x in links],
                        'morphology':morphology(text,morph)},
            'output_analysis':{'units':[asdict(x) for x in final_units],'relations':[asdict(x) for x in final_relations]},
            'sentence_edits':[asdict(e) for e in local],'discourse_edits':[asdict(e) for e in edits],
            'offset_bases':{'sentence_edits':'original','discourse_edits':'intermediate'},
            'surface_facts_preserved':facts(text)==facts(output),
            'semantic_equivalence_verified':False,'merge_sequences':merge_sequences}
