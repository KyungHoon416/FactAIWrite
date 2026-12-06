"""Conservative Korean reconstruction using anchored, typed clause frames.
No network, no detector, no learned model. Unknown forms are retained.
"""
from dataclasses import dataclass, asdict
from collections import Counter
import re
from .engine import transform, CONTEXTS
from .dynamic import generate, GENRES

CONTEXT = ('neutral','email','chat','formal','speech','first_meeting')
# A finite graph of action nodes and compatible surface realizations.
ACTIONS = {
    '검토': ('검토하겠습니다','검토할 예정입니다'),
    '확인': ('확인하겠습니다','확인할 예정입니다'),
    '점검': ('점검하겠습니다','점검할 예정입니다'),
    '분석': ('분석하겠습니다','분석할 예정입니다'),
    '협의': ('협의하겠습니다','협의할 예정입니다'),
    '공유': ('공유하겠습니다','공유할 예정입니다'),
    '조사': ('조사하겠습니다','조사할 예정입니다'),
    '개선': ('개선하겠습니다','개선할 예정입니다'),
    '수정': ('수정하겠습니다','수정할 예정입니다'),
    '테스트': ('테스트하겠습니다','테스트할 예정입니다'),
    '비교': ('비교하겠습니다','비교할 예정입니다'),
    '정리': ('정리하겠습니다','정리할 예정입니다'),
}
ACTION_RX = '|'.join(map(re.escape,ACTIONS))
# A prefix slot is copied exactly. Only registered suffixes are changed.
ACTION = re.compile(rf'(?P<prefix>.*?)(?P<action>{ACTION_RX})(?P<particle>을|를) 진행(?P<ending>하겠습니다|할 예정입니다)\.$')
CHAIN = re.compile(rf'(?P<prefix>.*?)(?P<action>검토|확인|점검|분석|정리) 후 (?P<next>전달드리겠습니다|공유하겠습니다|안내해 드리겠습니다|보고하겠습니다)\.$')
CONNECT = re.compile(r'(?P<prefix>.*?)(?P<action>검토|확인|점검|분석|정리)를 완료한 이후에 (?P<next>전달드리겠습니다|공유하겠습니다|보고하겠습니다)\.$')
# More complex or sensitive passages are copied without claiming verification.
PROTECTED = re.compile(r'["“”‘’「」『』`]|https?://|www\.|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\[[^\]]*\]|[()]|\b(?:doi|ISBN)\b', re.I)
RISK = re.compile(r'않|못|아니|없|제외|금지|반드시|경우|조건|다만|만약|가능성|추정|의무|법적|계약|인용|오직|만을|만 진행|대신')
ADNOMINAL = re.compile(r'(?:대한|관한|위한|따른|적인|한|된|할|하는|있는|없는|적인) $')
FACT = re.compile(r'\d+(?:[.,:/-]\d+)*(?:%|원|억|만|년|월|일|건|명|개)?|[A-Za-z][A-Za-z0-9_-]*')

@dataclass(frozen=True)
class Edit:
    start: int
    end: int
    original: str
    output: str
    rule: str
    reason: str
    status: str
    candidates: tuple[str, ...]
    risks: tuple[str, ...] = ()
    genre: str = "auto"

@dataclass(frozen=True)
class DocumentResult:
    original: str
    output: str
    context: str
    edits: tuple[Edit, ...]
    units: int
    unchanged_units: int
    surface_facts_preserved: bool
    genre: str = "auto"
    def to_dict(self):
        return asdict(self)


def facts(s):
    return Counter(FACT.findall(s))


def reconstruct_sentence(s, context):
    if PROTECTED.search(s) or RISK.search(s):
        return s, 'protected', '보호 표현 또는 복합 의미 포함', (s,)
    old = transform(s, context)
    if old.frame == 'greeting_introduction':
        return old.output, 'greeting', old.validation, tuple(c.text for c in old.candidates)
    m = ACTION.fullmatch(s)
    if m and (not m['prefix'] or m['prefix'].endswith(' ')):
        a, p = m['action'], m['prefix']
        if ADNOMINAL.search(p):
            return s, 'unknown', '수식어 결합 구문; 원문 유지', (s,)
        if m['particle'] != ('을' if (ord(a[-1])-0xAC00)%28 else '를'):
            return s, 'unknown', '등록되지 않은 조사 결합; 원문 유지', (s,)
        suffix = ACTIONS[a][0 if m['ending']=='하겠습니다' else 1]
        result = p+suffix+'.'
        return result, 'action_nominal', '대상·행위·시제 유지; 명사형 동작 표현 축약', (result,s)
    m = CHAIN.fullmatch(s)
    if m and (not m['prefix'] or m['prefix'].endswith(' ')):
        p,a,n = m['prefix'],m['action'],m['next']
        if ADNOMINAL.search(p):
            return s, 'unknown', '수식어 결합 구문; 원문 유지', (s,)
        variants = (f'{p}{a}한 뒤 {n}.',f'{p}{a}하고 나서 {n}.',s)
        return variants[0 if context != 'chat' else 1], 'action_sequence', '선행 행위 및 후속 행위 유지; 연결어 구문 변환', variants
    m = CONNECT.fullmatch(s)
    if m and (not m['prefix'] or m['prefix'].endswith(' ')):
        p,a,n = m['prefix'],m['action'],m['next']
        result=f'{p}{a}를 완료한 뒤 {n}.'
        return result,'completion_sequence','완료 조건 및 행위 순서 유지',(result,s)
    if old.frame == 'fixed_clause':
        return old.output, 'legacy_fixed', old.validation, tuple(c.text for c in old.candidates)
    return s,'unknown','지원하지 않는 구문; 원문 유지',(s,)


def transform_document(text: str, context: str='neutral', profile=None, genre='auto', allow_reviewed_edits=False) -> DocumentResult:
    if not isinstance(text,str): raise TypeError('text must be str')
    if context not in CONTEXTS: raise ValueError(f'context must be one of {CONTEXTS}')
    if genre not in GENRES: raise ValueError(f'genre must be one of {GENRES}')
    # Keep line breaks and punctuation whitespace exactly. Never split a decimal.
    # A line containing protected material is skipped as a whole to avoid crossing quotes.
    # If quotes might span lines, retain the entire document conservatively.
    if re.search(r'["“”‘’「」『』`]',text):
        return DocumentResult(text,text,context,(),1 if text.strip() else 0,1 if text.strip() else 0,True,genre)
    out=[]; edits=[]; units=0; pos=0
    for line in text.splitlines(keepends=True):
        if PROTECTED.search(line):
            units+=int(bool(line.strip())); out.append(line); pos+=len(line); continue
        pieces=re.split(r'(?<=[.!?])([ \t]+)(?=\S)',line)
        offset=pos
        for piece in pieces:
            stripped=piece.strip()
            if not stripped:
                out.append(piece); offset+=len(piece); continue
            units+=1
            lead=len(piece)-len(piece.lstrip()); tail=len(piece.rstrip())
            risks=(); matched_genre=genre
            frame=None if PROTECTED.search(stripped) or RISK.search(stripped) else generate(stripped,genre)
            if frame:
                matched_genre=frame.genre
                if profile is None:
                    safe=[v for v in frame.variants if not v.risks]
                    selected=safe[0]; candidates=tuple(v.text for v in safe)
                else:
                    selected,candidates=profile.rank_dynamic(stripped,context,frame,allow_reviewed_edits)
                new,rule,risks=selected.text,'dynamic_'+frame.name,selected.risks
                reason='등록된 구문 슬롯 조합; 일반 의미 동등성 미검증'
                if profile is not None: reason+='; 문서 유형별 선호 점수 적용'
                if risks: reason+='; 동일 사용자 평가 문장, 의미 변화 가능성 검토 필요'
            else:
                new, rule, reason, candidates = reconstruct_sentence(stripped,context)
            if profile is not None and rule in ('action_nominal','action_sequence','greeting'):
                new, candidates = profile.rank(stripped,context,rule,new,candidates)
                reason += '; 사용자 문체 선호 기반 후보 평가'
                if stripped.startswith('해당 내용을 ') and new.startswith('내용을 '):
                    reason += '; 동일 평가 문장 지시어 생략(참조 의미 확인 필요)' 
            if new!=stripped and facts(new)==facts(stripped):
                out.append(piece[:lead]+new+piece[tail:])
                status = 'reviewed_meaning_check' if risks else 'reference_review_required' if stripped.startswith('해당 내용을 ') and new.startswith('내용을 ') else 'frame_checked'
                edits.append(Edit(offset+lead,offset+tail,stripped,new,rule,reason,status,candidates,risks,matched_genre))
            else:
                out.append(piece)
            offset+=len(piece)
        pos+=len(line)
    output=''.join(out)
    if facts(text)!=facts(output):
        return DocumentResult(text,text,context,(),units,units,True,genre)
    return DocumentResult(text,output,context,tuple(edits),units,units-len(edits),True,genre)
