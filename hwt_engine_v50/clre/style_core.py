"""Bounded, explainable Korean editorial candidates, never authorship classification.
Rules are locally typed paraphrases; a rule match is not semantic proof.
"""
from dataclasses import dataclass
from collections import Counter
import re
from .quality import audit
from .semantic import signature
from .reconstruction import PROTECTED, RISK

GENRES = ('resume','business','academic','general')
PROSE = ('resume','business','general')
ALL = GENRES
@dataclass(frozen=True)
class Rule:
    id: str
    pattern: str
    replacement: str
    reason: str
    genres: tuple = ALL
    priority: int = 1
    structure: bool = False

# Each pattern has a local left boundary or explicit predicate context; no arbitrary synonyms.
RULES = (
    Rule('direct_predicate',r'(?<![가-힣])(?P<verb>검토|확인|분석|점검|정리|조사|협의|공유|비교|수정)(?:를|을) 진행(?P<ending>했습니다|합니다|하겠습니다|할 예정입니다)(?=[ .,!?]|$)',r'\g<verb>\g<ending>','명사형 동작과 진행 동사를 하나로 축약'),
    Rule('direct_implementation',r'(?<![가-힣])(?P<verb>운영|관리|지원|개발|기획)(?:을|를) 수행(?P<ending>했습니다|합니다|하겠습니다)(?=[ .,!?]|$)',r'\g<verb>\g<ending>','동작 명사와 수행 동사의 중복 완화'),
    Rule('conclude',r'(?<![가-힣])결론을 도출(?P<ending>하고자|했습니다|합니다|하겠습니다)',r'결론을 내리\g<ending>','관용적인 직접 표현',PROSE), # special conjugation below
    Rule('direction',r'(?<![가-힣])개선 방향을 수립(?P<end>하고|했습니다|합니다|하겠습니다)',r'개선 방향을 정\g<end>','추상적인 명사형 표현을 직접적인 동사로 변경',PROSE),
    Rule('importance',r'(?<![가-힣])중요하게 생각하는 것은', '중요하게 여기는 것은','간결한 서술 표현',PROSE),
    Rule('importance_end',r'(?<![가-힣])중요하게 생각합니다(?=\.)','중요하게 여깁니다','간결한 서술 표현',PROSE),
    Rule('collaboration',r'(?<![가-힣])협업하여(?= )','협업해','연결어미 축약',PROSE),
    Rule('review_connective',r'(?<![가-힣])검토하여(?= )','검토해','연결어미 축약',PROSE),
    Rule('analyze_connective',r'(?<![가-힣])분석하여(?= )','분석해','연결어미 축약',PROSE),
    Rule('consider_connective',r'(?<![가-힣])고려하여(?= )','고려해','연결어미 축약',PROSE),
    Rule('acquired',r'(?<![가-힣])갖추었습니다(?=\.)','갖췄습니다','동일한 과거 종결 표현 축약',PROSE),
    Rule('accumulated',r'(?<![가-힣])축적해 온(?= )','쌓아 온','일반적인 어휘 선택',PROSE),
    Rule('business_result',r'(?<![가-힣])사업적 성과(?=[을를이가은는로 ]|$)','사업 성과','불필요한 접미 표현 축약',PROSE),
    Rule('requirements',r'(?<![가-힣])고객의 요구사항(?=[을를이가은는 ]|$)','고객 요구사항','명사 수식 구조 축약',PROSE),
    Rule('continuous',r'(?<![가-힣])지속적으로 고민하며(?= )','꾸준히 고민하며','문맥에 한정한 일반어 표현',PROSE),
    Rule('design_operate',r'(?<![가-힣])기획하고 운영하며(?= )','기획·운영하며','병렬 동작 표현 간결화',PROSE),
    Rule('repeat',r'(?<![가-힣])재차 확인(?P<end>했습니다|합니다|하겠습니다)',r'다시 확인\g<end>','쉬운 어휘로 변경',PROSE),
    Rule('future_share',r'(?<![가-힣])공유드리도록 하겠습니다(?=\.)','공유드리겠습니다','중복된 의지 표현 축약',PROSE),
    Rule('deliver',r'(?<![가-힣])전달하도록 하겠습니다(?=\.)','전달하겠습니다','중복된 의지 표현 축약',PROSE),
    Rule('notify',r'(?<![가-힣])안내하도록 하겠습니다(?=\.)','안내하겠습니다','중복된 의지 표현 축약',PROSE),
    Rule('review_sequence',r'(?<![가-힣])(?P<verb>검토|확인|점검|분석|정리)한 이후에(?= )',r'\g<verb>한 뒤','시간 순서 표현 축약'),
    Rule('spelling_dwae',r'(?<![가-힣])되요(?=\.)','돼요','맞춤법 교정'),
    Rule('spelling_future',r'(?P<stem>[가-힣]+)할께요(?=\.)',r'\g<stem>할게요','맞춤법 교정'),
    Rule('spelling_done',r'(?P<stem>[가-힣]+)됬습니다(?=\.)',r'\g<stem>됐습니다','맞춤법 교정'),
    Rule('spacing_su',r'(?P<stem>[가-힣]+)할수(?= (?:있|없))',r'\g<stem>할 수','의존 명사 띄어쓰기'),
    Rule('spacing_after',r'(?<![가-힣])(?P<stem>확인|검토|점검|분석|정리)후(?= )',r'\g<stem> 후','시간 연결 표현 띄어쓰기'),
    Rule('split_coordination',r'(?<![가-힣])(?P<verb>확인|검토|점검|분석)했고 결과를 공유했습니다\.$',r'\g<verb>했습니다. 결과를 공유했습니다.','두 개의 완료 행위를 별도 문장으로 분리',PROSE,1,True),
)
# Exact ordered markers. No claim of full polarity/scope analysis.
MARKERS = re.compile(r'않|못|아니|없|제외|금지|반드시|경우|조건|다만|만약|가능성|추정|의무|법적|계약|오직|이상|이하|초과|미만|증가|감소|상승|하락|뿐만 아니라|해야|(?<!\S)안(?=\s)|전에는|후에는|때문에')
# Local scope risk: stylistic edits do not change cited/technical or conditional clauses.
SCOPE = re.compile(r'법적|계약|의무|금지|오직|만약|조건|반드시|이상|이하|초과|미만|유의(?:했|하|성)|통계적')

def scope_trace(s):
    s=re.sub(r'할수(?= )','할 수',s)
    return re.findall(r'할 수|해야|(?:일부|모든|전체|각각|최소|최대)(?= )',s)

def invariants(source,candidate):
    return {'surface':audit(source,candidate)['passed'], 'signature':signature(source)==signature(candidate), 'scope_markers':MARKERS.findall(source)==MARKERS.findall(candidate) and scope_trace(source)==scope_trace(candidate), 'linebreaks':re.findall(r'\r\n|\r|\n',source)==re.findall(r'\r\n|\r|\n',candidate)}

def replacement(rule,m):
    if rule.id=='conclude':
        return {'하고자':'결론을 내리고자','했습니다':'결론을 내렸습니다','합니다':'결론을 내립니다','하겠습니다':'결론을 내리겠습니다'}[m['ending']]
    if rule.id=='direction':
        return {'하고':'개선 방향을 정하고','했습니다':'개선 방향을 정했습니다','합니다':'개선 방향을 정합니다','하겠습니다':'개선 방향을 정하겠습니다'}[m['end']]
    if rule.id in ('direct_predicate','direct_implementation'):
        # Check the actual particle, not merely membership in 을/를.
        expected='을' if (ord(m['verb'][-1])-0xAC00)%28 else '를'
        if not m.group().startswith(m['verb']+expected+(' 진행' if rule.id=='direct_predicate' else ' 수행')): return m.group()
    return m.expand(rule.replacement)

def candidates(text,genre='resume',allow_structure=False):
    if genre not in GENRES: raise ValueError('unsupported genre')
    if PROTECTED.search(text) or SCOPE.search(text): return []
    found=[]
    for rule in RULES:
        if genre not in rule.genres or (rule.structure and (not allow_structure or RISK.search(text) or not re.fullmatch(r'[가-힣]+(?: [가-힣]+){0,4}(?:을|를) (?:확인|검토|점검|분석)했고 결과를 공유했습니다\.',text))): continue
        for m in re.finditer(rule.pattern,text):
            new=replacement(rule,m)
            if new==m.group(): continue
            # Avoid changing quoted, reported, or embedded text; entire sentence is protected above.
            candidate=text[:m.start()]+new+text[m.end():]
            checks=invariants(text,candidate)
            if not all(checks.values()): continue
            found.append(dict(start=m.start(),end=m.end(),original=m.group(),replacement=new,rule=rule.id,reason=rule.reason,priority=rule.priority,structure=rule.structure,checks=checks))
    return sorted(found,key=lambda c:(-c['priority'],c['start'],-(c['end']-c['start']),c['rule']))

def select(candidates):
    """Deterministic nonoverlapping selection; no claim of learned preference."""
    chosen=[]
    for c in candidates:
        if not any(c['start']<x['end'] and x['start']<c['end'] for x in chosen): chosen.append(c)
    return sorted(chosen,key=lambda c:c['start'])


def diagnostics(text):
    words=re.findall(r'[가-힣A-Za-z]+',text)
    counts=Counter(w for w in words if len(w)>=3)
    return {'characters':len(text),'words':len(words),'repeated_surface_terms':[{ 'term':w,'count':n} for w,n in counts.most_common(12) if n>1], 'nominal_action_count':len(re.findall(r'(?:을|를) (?:진행|수행)',text)), 'long_sentence_notice':len(text)>100,'specificity_note':'실적·수치·사례는 원문에 없으면 추가하지 않습니다.'}
