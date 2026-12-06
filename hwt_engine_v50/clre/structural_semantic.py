"""Bounded Korean structural comparison; explicit patterns, not a general SRL/NLI parser.
New evidence can warn, never authorize editing or establish semantic equivalence.
"""
import re
from dataclasses import asdict, dataclass
from .unified import VERSION, verify

# Restrict extraction to unquoted, single-clause shapes; do not guess coreference.
BLOCK = re.compile(r'["“”‘’\'「」『』<>\[\]()\n\r;:!?]|않|못|아니|없|금지|(?<!\S)안(?=\s)|(?:라고|라며|다고|다는|더라도|지만|거나|고서|하면서|한다면)(?=\s|$)')
NOUN = r'[가-힣]{2,15}'
ROLE = re.compile(rf'(?P<actor>{NOUN})(?:이|가|은|는) (?P<recipient>{NOUN})(?:에게|께) (?:(?P<object>{NOUN})(?:을|를) )?(?P<action>전달|문의|발송|제공|보고|안내|전송|지급|요청)(?P<tense>했습니다|합니다|하겠습니다)\.')
REORDERED = re.compile(rf'(?P<recipient>{NOUN})(?:에게|께) (?P<actor>{NOUN})(?:이|가|은|는) (?:(?P<object>{NOUN})(?:을|를) )?(?P<action>전달|문의|발송|제공|보고|안내|전송|지급|요청)(?P<tense>했습니다|합니다|하겠습니다)\.')
DIRECTION = re.compile(rf'(?P<actor>{NOUN})(?:이|가|은|는) (?P<amount>\d+(?:\.\d+)?% )?(?P<direction>증가|감소|상승|하락|확대|축소)(?P<tense>했습니다|합니다|하겠습니다)\.')
BOUND = re.compile(rf'(?P<actor>{NOUN})(?:이|가|은|는) (?P<amount>\d+(?:\.\d+)?\s*(?:억원|만원|원|%|명|건|개|점|일|시간)) (?P<bound>이상|이하|초과|미만)입니다\.')
SCOPE = re.compile(rf'(?P<scope>일부|모든) (?P<actor>{NOUN})(?:이|가|은|는) (?P<action>참석|신청|참여|동의|응답)(?P<tense>했습니다|합니다|하겠습니다)\.')
MODALITY = re.compile(rf'(?P<object>{NOUN})(?:을|를|은|는) (?P<action>공개|제출|저장|삭제|확인|등록|신청|변경|사용|열람)할 (?P<modality>수 있습니다|필요가 있습니다|계획입니다|예정입니다|의무가 있습니다)\.|(?P<object2>{NOUN})(?:을|를|은|는) (?P<action2>공개|제출|저장|삭제|확인|등록|신청|변경|사용|열람)해야 합니다\.')
# Closed morphology inventory. Canonicalize only forms observed in complete event clauses.
EVENT_FORMS = {
 '완료':('완료되어','완료되면','완료됐습니다','완료됩니다'),
 '시작':('시작되어','시작되면','시작됐습니다','시작됩니다'),
 '종료':('종료되어','종료되면','종료됐습니다','종료됩니다'),
 '연기':('연기되어','연기되면','연기됐습니다','연기됩니다'),
 '취소':('취소되어','취소되면','취소됐습니다','취소됩니다'),
 '접수':('접수되어','접수되면','접수됐습니다','접수됩니다'),
 '삭제':('삭제하여','삭제하면','삭제했습니다','삭제합니다'),
 '발송':('발송하여','발송하면','발송했습니다','발송합니다'),
 '승인':('승인하여','승인하면','승인했습니다','승인합니다'),
 '등록':('등록하여','등록하면','등록했습니다','등록합니다'),
}
EVENT_INDEX={f:(k,i) for k,forms in EVENT_FORMS.items() for i,f in enumerate(forms)}
EVENT=re.compile(rf'(?P<entity>{NOUN})(?P<particle>이|가|은|는|을|를) (?P<verb>{"|".join(EVENT_INDEX)})')
SEQUENCE=re.compile(rf'(?P<first>{NOUN})(?:을|를) (?P<first_action>확인|검토|점검|분석|작성|등록|저장|삭제)한 (?P<link>뒤|후|이후에) (?P<second>{NOUN})(?:을|를) (?P<second_action>확인|검토|점검|분석|작성|등록|저장|삭제|공유|발송|제출)(?P<tense>했습니다|합니다|하겠습니다)\.')
DIRECTION_GROUPS=({'증가','감소'},{'상승','하락'},{'확대','축소'})

@dataclass(frozen=True)
class Frame:
    family: str
    slots: dict
    # These are source spans for audit, not a proof of semantic roles.
    spans: dict
    def to_dict(self): return asdict(self)

def check_text(s):
    if not isinstance(s,str) or not s.strip() or len(s)>180 or '\n' in s or '\r' in s:
        raise ValueError('single-line text of 1–180 characters required')

def extract(text):
    check_text(text)
    if BLOCK.search(text) or text.count('.')!=1: # decimals handled below without internal punctuation ambiguity
        if BLOCK.search(text) or re.sub(r'(?<=\d)\.(?=\d)','',text).count('.')!=1: return None
    def frame(family,m,slots=None):
        return Frame(family,slots if slots is not None else m.groupdict(),{k:[m.start(k),m.end(k)] for k,v in m.groupdict().items() if v is not None})
    for family,pat in [('transfer',ROLE),('transfer',REORDERED),('direction',DIRECTION),('bound',BOUND),('scope',SCOPE),('sequence',SEQUENCE)]:
        m=pat.fullmatch(text)
        if m:
            d=m.groupdict()
            if family=='sequence': d.pop('link')
            return frame(family,m,d)
    m=MODALITY.fullmatch(text)
    if m:
        return frame('modality',m,{'object':m['object'] or m['object2'],'action':m['action'] or m['action2'],'modality':m['modality'] or '해야 합니다'})
    # Events are ordered, with the role marker retained. Both events must have a supported verb.
    if text.endswith('.'):
        parts=text[:-1].split(' ')
        if len(parts)==4:
            x=EVENT.fullmatch(' '.join(parts[:2])); y=EVENT.fullmatch(' '.join(parts[2:]));
            if x and y:
                a,i=EVENT_INDEX[x['verb']]; b,j=EVENT_INDEX[y['verb']]
                if (i,j) in ((0,2),(1,3)):
                    def event(m,verb): return (m['entity'], 'object' if m['particle'] in ('을','를') else 'subject_or_topic',verb)
                    return Frame('causal' if i==0 else 'conditional',{'first':event(x,a),'second':event(y,b)}, {'first':[0,len(' '.join(parts[:2]))],'second':[len(' '.join(parts[:2]))+1,len(text)-1]})
    return None

def structural_compare(a,b):
    check_text(a); check_text(b)
    x,y=extract(a),extract(b); reason=[]; status='insufficient'
    if a==b: status='identical'
    elif x and y and x.family==y.family:
        p,q=x.slots,y.slots; f=x.family
        if p==q: status='same_bounded_frame'
        elif f=='transfer' and p['actor']==q['recipient'] and p['recipient']==q['actor'] and all(p[k]==q[k] for k in ('action','object','tense')):
            reason=['actor_recipient_reversal']
        elif f=='direction' and all(p[k]==q[k] for k in ('actor','amount','tense')) and any({p['direction'],q['direction']}==g for g in DIRECTION_GROUPS):
            reason=['opposite_direction']
        elif f=='bound' and p['actor']==q['actor'] and p['amount']==q['amount'] and p['bound']!=q['bound']:
            reason=['bound_changed']
        elif f=='scope' and all(p[k]==q[k] for k in ('actor','action','tense')) and p['scope']!=q['scope']:
            reason=['quantifier_changed']
        elif f=='modality' and p['object']==q['object'] and p['action']==q['action'] and {p['modality'],q['modality']} in ({'수 있습니다','해야 합니다'},{'수 있습니다','의무가 있습니다'}):
            reason=['permission_obligation_changed']
        elif f in ('causal','conditional') and p['first']==q['second'] and p['second']==q['first']:
            reason=[f+'_reversal']
        elif f=='sequence' and p['tense']==q['tense'] and (p['first'],p['first_action'])==(q['second'],q['second_action']) and (p['second'],p['second_action'])==(q['first'],q['first_action']):
            reason=['event_order_reversal']
        if reason: status='structural_warning'
    return {'status':status,'reasons':reason,'original_frame':x.to_dict() if x else None,'candidate_frame':y.to_dict() if y else None,'semantic_equivalence_verified':False,'auto_applied':False}

def compare(a,b,model=None):
    structure=structural_compare(a,b); rule=verify(a,b)
    neural=model.compare(a,b) if model is not None else None
    if a==b: status='identical'
    elif rule['status']=='mismatch': status='rule_mismatch'
    elif structure['status']=='structural_warning': status='structural_warning'
    elif neural and neural['status']=='model_change_warning': status='model_change_warning'
    elif neural and neural['status']=='rule_and_model_support': status='rule_and_model_support'
    else: status='insufficient'
    return {'version':VERSION,'original':a,'candidate':b,'status':status,'structure':structure,'rule_evidence':rule,'neural_evidence':neural,'semantic_equivalence_verified':False,'auto_applied':False,'external_api_calls':0}
