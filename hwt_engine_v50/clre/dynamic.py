"""Typed Korean clause grammar, bounded composition, explicit review gates.
No general parser or semantic equivalence model. Unmatched sentences are untouched.
"""
from dataclasses import dataclass
from itertools import product
import re

GENRES = ('auto', 'business_report', 'business_chat', 'business_plan', 'academic', 'cover_letter')
TYPE_MAP = dict(zip(('업무보고','업무 메신저','사업계획서','논문','자기소개서'), GENRES[1:]))

@dataclass(frozen=True)
class Variant:
    text: str
    features: tuple[str,...] = ()
    risks: tuple[str,...] = ()

@dataclass(frozen=True)
class Frame:
    name: str
    genre: str
    slots: dict
    variants: tuple[Variant,...]

RULES = {
    'process': ('business_report', r'(?P<ref>해당 )?(?P<topic>프로젝트|사업|과제)의 (?P<goal>성공적인 추진|원활한 진행|안정적인 운영)을 위해 체계적인 (?P<object>업무 프로세스|업무 절차|운영 절차|관리 체계)를 구축할 예정입니다\.'),
    'review_sequence': ('business_chat', r'(?P<ref>관련 |해당 )?(?P<object>내용|자료|결과|안건|문서)(?P<particle>을|를) (?P<adverb>종합적으로 |면밀히 |충분히 )?검토하여 (?P<time>추후 |내일 |이후 )?(?P<next>공유드리|전달드리|안내드리)도록 하겠습니다\.'),
    'strategy_need': ('business_plan', r'(?P<target>시장 경쟁력|서비스 경쟁력|업무 효율|운영 효율) (?P<action>강화|향상|개선)(?P<particle>을|를) 위한 (?P<quality>효과적인 )?(?P<object>전략|방안) 수립이 필요합니다\.'),
    'research_result': ('academic', r'(?P<source>본 연구|본 조사|본 분석)를 통해 도출된 결과는 (?P<tail>향후 (?:관련 분야|해당 분야|교육 분야|후속 연구)의 발전에 기여할 수 있을 것으로 기대된다\.)'),
    'experience': ('cover_letter', r'(?P<subject>저는 )?(?P<experience>다양한 업무 경험|여러 업무 경험|다양한 프로젝트 경험|실무 경험|팀 프로젝트 경험)을 통해 (?P<skill>문제 해결 능력|협업 능력|의사소통 능력|분석 능력)을 향상시킬 수 있었습니다\.'),
}
RULES = {k:(g,re.compile(p)) for k,(g,p) in RULES.items()}

def obj_particle(s):
    return '을' if (ord(s[-1])-0xAC00)%28 else '를'

def generate(source, genre='auto'):
    if genre not in GENRES: raise ValueError('unsupported genre')
    for name,(g,pattern) in RULES.items():
        if genre not in ('auto',g): continue
        m=pattern.fullmatch(source)
        if not m: continue
        d={k:v or '' for k,v in m.groupdict().items()}
        variants=[]
        def add(text, features=(), risks=()):
            variants.append(Variant(text,tuple(features),tuple(risks)))
        if name=='process':
            root=f"{d['topic']}의 {d['goal']}을 위해 "
            add(source)
            add(f"{d['ref']}{root}체계적인 {d['object']}를 구축할 계획입니다.",('plan_ending',))
            for ref in dict.fromkeys((d['ref'],'')):
                risks=('establish_vs_systematize',)+ (('reference_removed',) if ref!=d['ref'] else ())
                add(f"{ref}{root}{d['object']}를 체계화할 예정입니다.",('direct_predicate',),risks)
        elif name=='review_sequence':
            if d['particle'] != obj_particle(d['object']): continue
            for ref, connector, timing in product(dict.fromkeys((d['ref'],'')),('한 뒤','한 후'),dict.fromkeys((d['time'],'' if d['time']=='추후 ' else d['time']))):
                risks=tuple(k for k,v in [('reference_removed',ref!=d['ref']),('time_removed',timing!=d['time'])] if v)
                add(f"{ref}{d['object']}{d['particle']} {d['adverb']}검토{connector} {timing}{d['next']}겠습니다.",('direct_ending','connector_han_hu' if connector=='한 후' else 'connector_han_dui'),risks)
        elif name=='strategy_need':
            if d['particle']!=obj_particle(d['action']): continue
            pairs={('시장 경쟁력','강화'),('서비스 경쟁력','강화'),('업무 효율','향상'),('운영 효율','향상'),('업무 효율','개선'),('운영 효율','개선')}
            if (d['target'],d['action']) not in pairs: continue
            verb='개선하기' if d['action']=='개선' else '높이기'
            root=f"{d['target']}{obj_particle(d['target'])} {verb} 위한 "
            add(f"{root}{d['quality']}{d['object']} 수립이 필요합니다.",('verbal_purpose',))
            add(f"{root}{d['quality']}{d['object']}{obj_particle(d['object'])} 수립할 필요가 있습니다.",('verbal_purpose','direct_predicate'))
            risks=('explicit_establishment_removed',)+ (('quality_modifier_removed',) if d['quality'] else ())
            subject_particle='이' if obj_particle(d['object'])=='을' else '가'
            add(f"{root}{d['object']}{subject_particle} 필요합니다.",('verbal_purpose','direct_predicate'),risks)
        elif name=='research_result':
            add(f"{d['source']}의 결과는 {d['tail']}",('compact_research_attribution',))
            add(f"{d['source']}에서 도출한 결과는 {d['tail']}",('explicit_research_attribution',))
        elif name=='experience':
            root=f"{d['experience']}을 통해 {d['skill']}을 "
            add(f"{d['subject']}{root}키울 수 있었습니다.",('plain_verb',))
            for subject in dict.fromkeys((d['subject'],'')):
                risks=('ability_to_actual_achievement',)+ (('subject_removed',) if subject!=d['subject'] else ())
                add(f"{subject}{root}키웠습니다.",('plain_verb',),risks)
        add(source)
        # Unique, bounded candidates. Prefer conservative variant on duplicates.
        unique={}
        for v in variants: unique.setdefault(v.text,v)
        return Frame(name,g,d,tuple(unique.values()))
    return None
