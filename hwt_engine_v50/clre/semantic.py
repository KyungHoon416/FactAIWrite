"""Conservative symbolic semantic checks for Korean editorial transformations.
A rule match is evidence, not proof of semantic equivalence. Unknowns abstain.
"""
from dataclasses import asdict, dataclass
import re
from . import syntax
from .engine import CONTEXTS, parse_greeting
from .dynamic import GENRES, generate
from .reconstruction import PROTECTED, RISK, FACT, transform_document
from .discourse import analyze

# Keep signed amounts, comparisons and ordering, not just a bag of numbers.
QUANTITY = re.compile(r'(?:(?:[+\-−]|약\s*|최소\s*|최대\s*)?\d+(?:[.,:/-]\d+)*(?:\s*(?:%|억원|만원|원|억|만|년|월|일|건|명|개))?(?:\s*(?:이상|이하|초과|미만))?)')
NEGATION = re.compile(r'않|못|아니|없|금지|제외|(?<!\S)안(?=\s)')
# Restrict aliases to a particular argument and clause shape; not global synonyms.
STRATEGY = re.compile(r'(?P<target>시장 경쟁력|서비스 경쟁력)(?:을 강화하기|을 높이기| 강화를) 위한 (?P<quality>효과적인 )?전략(?:을 수립하겠습니다|을 마련하겠습니다|을 수립할 예정입니다|을 마련할 예정입니다| 수립이 필요합니다|을 수립할 필요가 있습니다|을 마련할 필요가 있습니다)\.')
RESEARCH = re.compile(r'(?P<source>본 연구|본 조사|본 분석)(?:를 통해 도출된|의|에서 도출한) 결과는 (?P<tail>향후 (?:관련 분야|해당 분야|교육 분야|후속 연구)의 발전에 기여할 수 있을 것으로 기대된다\.)')
EXPERIENCE = re.compile(r'(?P<subject>저는 )?(?P<experience>다양한 업무 경험|여러 업무 경험|다양한 프로젝트 경험|실무 경험|팀 프로젝트 경험)을 통해 (?P<skill>문제 해결 능력|협업 능력|의사소통 능력|분석 능력)을 (?:향상시킬|키울) 수 있었습니다\.')

@dataclass(frozen=True)
class Evidence:
    status: str
    rule: str
    differences: tuple[str, ...] = ()
    semantic_equivalence_verified: bool = False

    @property
    def accepted(self):
        return self.status in ('identical', 'rule_supported')

    def to_dict(self):
        return {**asdict(self), 'accepted': self.accepted}


def signature(text):
    """Exact, ordered surface invariants. Deliberately not a quantity parser."""
    return (tuple(QUANTITY.findall(text)), tuple(FACT.findall(text)), tuple(NEGATION.findall(text)))


def canonical(sentence):
    p = syntax.parse_sentence(sentence)
    if p['status'] == 'parsed':
        return 'predicate_frame', p['frame']
    m = STRATEGY.fullmatch(sentence)
    if m:
        ending = ('necessary' if '필요' in sentence else 'planned' if '예정' in sentence else 'commitment')
        # Keep the original target, quality modifier and action intent.
        return 'competition_strategy', {**m.groupdict(), 'ending': ending}
    for rule, pattern in [('research_attribution', RESEARCH), ('experience_ability', EXPERIENCE)]:
        m = pattern.fullmatch(sentence)
        if m: return rule, m.groupdict()
    # Same greeting and self-introduction, with only comma/period formatting changed.
    m = re.fullmatch(r'(안녕하세요|안녕하십니까|반갑습니다)[.,]? ([가-힣]{2,4})입니다\.', sentence)
    if m and parse_greeting(sentence):
        return 'greeting_punctuation', {'greeting':m[1], 'name':m[2]}
    return None


def compare_semantics(source, candidate, *, genre='auto'):
    if not isinstance(source, str) or not isinstance(candidate, str):
        raise TypeError('source and candidate must be str')
    if genre not in GENRES: raise ValueError('unsupported genre')
    if source == candidate: return Evidence('identical', 'no_edit')
    a, b = signature(source), signature(candidate)
    differences = tuple(k for k,x,y in zip(('quantity_or_order','surface_fact_or_order','negation'),a,b) if x != y)
    if differences: return Evidence('mismatch','surface_invariant',differences)
    if any(PROTECTED.search(s) or RISK.search(s) or NEGATION.search(s) for s in (source,candidate)):
        return Evidence('unknown','protected_scope')
    # Compare canonical representations only within a single known construction.
    x, y = canonical(source), canonical(candidate)
    # The more specific strategy frame can overlap with the predicate grammar; prefer
    # the explicit strategy frame for both endpoints when applicable.
    if STRATEGY.fullmatch(source) and STRATEGY.fullmatch(candidate):
        def strategy(s):
            m=STRATEGY.fullmatch(s)
            return ('competition_strategy', {**m.groupdict(), 'ending':'necessary' if '필요' in s else 'planned' if '예정' in s else 'commitment'})
        x,y=strategy(source),strategy(candidate)
    if x and y and x[0]==y[0]:
        diffs=tuple(k for k in x[1] if x[1][k]!=y[1].get(k))
        return Evidence('mismatch' if diffs else 'rule_supported', x[0], diffs)
    # Directional, audited variants from existing typed grammar. Never unlock flagged edits.
    frame=generate(source,genre)
    if frame:
        v=next((v for v in frame.variants if v.text==candidate),None)
        if v is not None:
            if v.risks: return Evidence('unknown','review_required',v.risks)
            return Evidence('rule_supported','typed_variant:'+frame.name)
    return Evidence('unknown','unsupported_pair')


def reconstruct_semantic(text, context='neutral', profile=None, genre='auto'):
    """Gate each candidate before selection; preserve exact document offsets.
    Does not merge sentences or apply risky reviewed edits. Legacy APIs unchanged.
    """
    if not isinstance(text,str): raise TypeError('text must be str')
    if context not in CONTEXTS or genre not in GENRES: raise ValueError('unsupported context or genre')
    units,_=analyze(text)
    parts=[]; cursor=0; reports=[]; edits=[]
    for u in units:
        s=u.text
        pool=[]
        if not u.protected:
            base=transform_document(s,context,profile,genre,False)
            # Preserve existing ranking, but discard unsupported or flagged candidates.
            if base.edits and len(base.edits)==1:
                e=base.edits[0]
                pool.extend([base.output,*e.candidates])
            proposed,_,_=syntax.propose(s)
            if proposed!=s: pool.append(proposed)
            # Add contextual strategy variants only in supported frames.
            if STRATEGY.fullmatch(s):
                pool.append(s.replace(' 강화를 위한','을 높이기 위한').replace('을 강화하기 위한','을 높이기 위한'))
        pool=list(dict.fromkeys([c for c in pool if c!=s]+[s]))
        checks=[{'candidate':c,**compare_semantics(s,c,genre=genre).to_dict()} for c in pool]
        chosen=next(c['candidate'] for c in checks if c['accepted'])
        if chosen!=s:
            parts.extend((text[cursor:u.start],chosen)); cursor=u.end
            edits.append({'start':u.start,'end':u.end,'original':s,'output':chosen,'evidence':compare_semantics(s,chosen,genre=genre).to_dict()})
        reports.append({'unit':u.id,'original':s,'selected':chosen,'protected':u.protected,'candidates':checks})
    parts.append(text[cursor:]); output=''.join(parts)
    rolled_back=signature(text)!=signature(output)
    if rolled_back: output=text; edits=[]
    return {'version':'0.7','original':text,'output':output,'edits':edits,'units':reports,
            'surface_invariants_preserved':signature(text)==signature(output),'rolled_back':rolled_back,
            'semantic_equivalence_verified':False,'backend':'symbolic_bounded','external_api_calls':0}
