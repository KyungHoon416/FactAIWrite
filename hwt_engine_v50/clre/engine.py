"""CLRE 0.1: deterministic Korean phrase-frame reconstruction.
Only recognizes explicit, narrowly scoped frames. Unknown inputs are preserved.
"""
from dataclasses import dataclass, asdict
from pathlib import Path
import json
import re
from itertools import product
from collections import Counter

GRAPH = json.loads(Path(__file__).with_name('graph.json').read_text(encoding='utf-8'))
CONTEXTS = ('neutral', 'email', 'chat', 'formal', 'speech', 'first_meeting')
GREETING = re.compile(r'(?P<greet>안녕하세요|안녕하십니까|반갑습니다)[.,!]?\s*(?:저는\s+)?(?P<name>[가-힣]{2,4}?)(?P<ending>입니다|이라고 합니다|라고 합니다)\.?')
# Only explicitly recognized fixed clauses, no broad synonym substitution.
CLAUSES = {
    '검토를 진행하겠습니다.': '검토하겠습니다.',
    '확인을 진행하겠습니다.': '확인하겠습니다.',
    '안내를 드리겠습니다.': '안내해 드리겠습니다.',
}

@dataclass(frozen=True)
class Candidate:
    text: str
    score: int
    reason: str

@dataclass(frozen=True)
class Result:
    original: str
    output: str
    context: str
    frame: str
    slots: dict
    candidates: list[Candidate]
    changed: bool
    validation: str

    def to_dict(self):
        return asdict(self)


def parse_greeting(text):
    match = GREETING.fullmatch(text)
    if not match:
        return None
    data = match.groupdict()
    if data['name'] in {'학생','교사','원장','팀장','대표','직원','회사','고객','담당자','관리자','사용자','지원자','개발자','기획자','직장인','한국인','사람','친구','부장','과장','대리','사원','선생님'}:
        return None
    return data


def has_batchim(name):
    return (ord(name[-1]) - 0xAC00) % 28 != 0


def facts(text):
    # A conservative surface invariant; not a general semantic inference model.
    return Counter(re.findall(r'\d+(?:[.,]\d+)*|https?://[^\s]+|[A-Za-z][A-Za-z0-9_-]*', text))


def verify_greeting(source, candidate, context):
    before = parse_greeting(source)
    if not before:
        return False
    # Validate against the original identity, not a second ambiguous name parse.
    name_pattern = re.escape(before['name'])
    candidate_pattern = re.compile(GREETING.pattern.replace('[가-힣]{2,4}?', name_pattern))
    match = candidate_pattern.fullmatch(candidate)
    if not match:
        return False
    after = match.groupdict()
    if after['greet'] == '반갑습니다' and before['greet'] != '반갑습니다' and context != 'first_meeting':
        return False
    # Don't silently remove the explicit meeting sentiment from the input.
    if before['greet'] == '반갑습니다' and after['greet'] != '반갑습니다':
        return False
    if after['ending'] == '이라고 합니다' and not has_batchim(after['name']):
        return False
    if after['ending'] == '라고 합니다' and has_batchim(after['name']):
        return False
    return facts(source) == facts(candidate)


def transform(text: str, context: str = 'neutral') -> Result:
    if context not in CONTEXTS:
        raise ValueError(f'context must be one of {CONTEXTS}')
    if not isinstance(text, str):
        raise TypeError('text must be str')
    source = text.strip()
    slots = parse_greeting(source)
    if slots and slots['ending'] == '입니다':
        candidates = {source: Candidate(source, 0, '원문 유지 후보')}
        for g, i, sep in product(GRAPH['greeting'], GRAPH['introduction'], GRAPH['separators']):
            if context not in g['contexts'] or context not in i['contexts'] or context not in sep['contexts']:
                continue
            if g.get('requires') and context != g['requires']:
                continue
            if 'batchim' in i and i['batchim'] != has_batchim(slots['name']):
                continue
            result = g['text'] + sep['text'] + i['template'].format(name=slots['name'])
            if not verify_greeting(source, result, context):
                continue
            # These integer weights are transparent preferences, not probabilities.
            score = 10
            if i['id'] == 'plain' and context in ('neutral','email','chat','formal'):
                score += 4
            if i['id'].startswith('spoken') and context == 'first_meeting':
                score += 4
            if i['id'] == 'subject' and context == 'speech':
                score += 4
            if sep['text'] == '. ' and context == 'neutral':
                score += 1
            if result == source:
                score += 2
            candidates[result] = Candidate(result, score, f'{g["id"]} + {i["id"]}; {context} 문맥')
        ranked = sorted(candidates.values(), key=lambda c: (-c.score, c.text != source, c.text))
        best = ranked[0].text
        frame, validation = 'greeting_introduction', '인사 프레임 및 이름 보존 확인 (규칙 기반)'
    elif source in CLAUSES and context != 'neutral':
        best = CLAUSES[source]
        ranked = [Candidate(best, 10, '검증 대상 고정 구문의 명사형 표현 축약'), Candidate(source, 0, '원문 유지 후보')]
        frame, validation = 'fixed_clause', '등록된 구문 변환; 일반 의미 검증 미지원'
        slots = {}
    else:
        best = source
        ranked = [Candidate(source, 0, '지원하지 않는 구문 또는 수정 불필요')]
        frame, validation = 'unchanged', '변경 없음; 일반 문장 의미 판정 미수행'
        slots = {}
    # Preserve all leading/trailing whitespace, including whitespace-only input.
    output = text if best == source else text[:len(text)-len(text.lstrip())] + best + text[len(text.rstrip()):]
    return Result(text, output, context, frame, slots, ranked, output != text, validation)
