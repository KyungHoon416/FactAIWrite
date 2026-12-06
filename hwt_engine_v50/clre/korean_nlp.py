"""Span-based Korean surface analysis. No author detection or semantic proof.
The built-in backend is a conservative, single-clause heuristic, not a trained parser.
Optional Kiwi provides real morphological tokens, never an automatic rewrite oracle.
"""
from functools import lru_cache
import re
from .discourse import analyze

TOKEN = re.compile(r'[가-힣]+|[A-Za-z0-9]+(?:[.,:/-][A-Za-z0-9]+)*|[^\s]')
EOJEOL = re.compile(r'\S+')
# Explicit final predicate inventory. Unknown forms are deliberately not guessed.
STEMS = ('검토','확인','분석','점검','정리','수립','개선','강화','공유','보고','작성','조사','협의','수정','비교','테스트','제출','등록','발송','승인','처리','결제','취소','신청','저장','전달','설명','발표','운영','개발','준비','완료','지원','진행','선택','사용','관리','예약','계산','측정','기록','연구','검증','반영','구매','판매','변경','추가','삭제','접수','납부','환불','문의','답변','확대','축소','발견','수집','보관','보호','예방')
HADA = re.compile(r'(?P<stem>'+ '|'.join(STEMS) + r')(?P<ending>하겠습니다|했습니다|합니다|한다|했다|해요|했어요|하세요|할 예정입니다|할 계획입니다|하지 않습니다|하지 않겠습니다|하지 않았습니다)')
OTHER = re.compile(r'(?P<stem>읽|받|먹|찾|보내|만들|닫|열|높이|줄이|늘리|쓰|보|사|팔|가|오|주|되)(?P<ending>겠습니다|습니다|ㅂ니다|었다|았다|어요|아요|을 예정입니다|을 계획입니다)')
IRREGULAR = {'읽었습니다':('읽','었습니다'),'받았습니다':('받','았습니다'),'보냈습니다':('보내','었+습니다'),'만들었습니다':('만들','었습니다'),'닫았습니다':('닫','았습니다'),'열었습니다':('열','었습니다'),'줄였습니다':('줄이','었+습니다'),'늘렸습니다':('늘리','었+습니다'),'썼습니다':('쓰','었+습니다'),'봤습니다':('보','았+습니다'),'샀습니다':('사','았+습니다'),'갔습니다':('가','았+습니다'),'왔습니다':('오','았+습니다'),'줬습니다':('주','었+습니다'),'됩니다':('되','ㅂ니다'),'봅니다':('보','ㅂ니다'),'보냅니다':('보내','ㅂ니다'),'만듭니다':('만들','ㅂ니다'),'높입니다':('높이','ㅂ니다'),'줄입니다':('줄이','ㅂ니다'),'늘립니다':('늘리','ㅂ니다'),'씁니다':('쓰','ㅂ니다'),'갑니다':('가','ㅂ니다'),'옵니다':('오','ㅂ니다')}
TIME = {'오늘','내일','어제','모레','그제','지금','지난주','다음주','이번주','오전','오후','매일','매주'}
ADVERBS = {'직접','먼저','다시','아직','이미','함께','따로','빠르게','천천히','꼼꼼히','정확히','즉시','반드시','곧','안','못','매우','더'}
PARTICLES = [('에게서','source'),('한테서','source'),('으로','oblique'),('에게','recipient'),('한테','recipient'),('께서','subject'),('에서','location_or_source'),('까지','limit'),('부터','source'),('은','topic'),('는','topic'),('이','subject'),('가','subject'),('을','object'),('를','object'),('에','time_or_location'),('로','oblique'),('도','additive'),('만','restrictive'),('와','coordination_or_comitative'),('과','coordination_or_comitative')]
PAIRS={'은':True,'는':False,'이':True,'가':False,'을':True,'를':False}
# Relative/subordinate and coordinated clauses require a broader syntactic model.
COMPLEX = re.compile(r'(?:고|며|거나|지만|으므로|므로|어서|아서|해서|하여|하면|라면|한다면|기 위해|기 때문에|한 뒤|한 후)(?=\s)|(?:^|\s)(?:및|또는|그리고|그러나|하지만|따라서|만약|때문에)(?=\s)|(?:한|하는|했던|하던|되는|된|할|있는|없는)(?=\s)')


def _coda(s):
    return (ord(s[-1])-0xAC00)%28 if s and '가'<=s[-1]<='힣' else None


def _particle(s):
    for suffix,role in PARTICLES:
        if s.endswith(suffix) and len(s)>len(suffix):
            stem=s[:-len(suffix)]; coda=_coda(stem)
            if coda is None: continue
            if suffix in PAIRS and bool(coda)!=PAIRS[suffix]: continue
            if suffix=='으로' and coda in (0,8): continue
            if suffix=='로' and coda not in (0,8): continue
            return stem,suffix,role
    return None


def _predicate(s):
    for pat in (HADA,OTHER):
        m=pat.fullmatch(s)
        if m: return m['stem'],m['ending']
    return IRREGULAR.get(s)


def _modality(s):
    if '않' in s: polarity='negative'
    else: polarity='unspecified'
    if '예정' in s or '계획' in s or '겠습니다' in s: tense='future_or_intention'
    elif re.search(r'했|었|았|냈|렸|썼|봤|샀|갔|왔|줬',s): tense='past'
    else: tense='nonpast_or_unspecified'
    return tense,polarity


def _node(text,start,end,role,**kw):
    return dict(start=start,end=end,text=text[start:end],role=role,**kw)


def analyze_clause(text,offset=0):
    """Return exact spans. A single root plus tentative case dependencies, or abstain."""
    raw=[_node(text,m.start(),m.end(),'unclassified') for m in EOJEOL.finditer(text)]
    surface=text.rstrip(); body=surface.rstrip('.!?。！？').rstrip()
    pred=None
    # Try a compound final ending first; use exact boundary and retain source form.
    for m in EOJEOL.finditer(body):
        value=body[m.start():]; info=_predicate(value)
        if info:
            pred=(m.start(),len(body),info); break
    reasons=[]; nodes=[]; edges=[]
    if pred is None: reasons.append('unknown_final_predicate')
    else:
        a,b,(stem,ending)=pred; prefix=body[:a]
        if COMPLEX.search(prefix) or re.search(r'[,;:()\[\]"“”]',prefix): reasons.append('complex_or_coordinated_clause')
        if re.search(r'\S+(?:했다|한다|합니다|했습니다|됩니다)(?=\s)',prefix): reasons.append('multiple_predicates')
        pending=[]
        def flush_pending():
            for x in pending: nodes.append(x)
            pending.clear()
        for m in EOJEOL.finditer(prefix):
            s=m.group(); i,j=m.span()
            if s in TIME or re.fullmatch(r'\d+(?:년|월|일|시|분)',s):
                flush_pending(); nodes.append(_node(text,i,j,'time')); continue
            if s in ADVERBS:
                flush_pending(); nodes.append(_node(text,i,j,'adverb')); continue
            if not re.fullmatch('[가-힣]+',s):
                flush_pending(); nodes.append(_node(text,i,j,'unclassified')); continue
            p=_particle(s)
            if p:
                base,particle,role=p
                # Do not silently resolve topic as grammatical subject.
                start=pending[0]['start'] if pending else i
                pending.clear()
                nodes.append(_node(text,start,j,role,marker=particle,marker_start=j-len(particle),stem_surface=text[start:j-len(particle)]))
            else:
                pending.append(_node(text,i,j,'unclassified'))
        flush_pending()
        tense,polarity=_modality(body[a:b]); nodes.append(_node(text,a,b,'predicate',lemma_hint=stem,ending_hint=ending,tense_hint=tense,polarity_hint=polarity))
        for role in ('subject','object','topic'):
            if sum(n['role']==role for n in nodes)>1: reasons.append('ambiguous_multiple_'+role)
        if any(n['role']=='unclassified' for n in nodes): reasons.append('unclassified_prefix')
        if any(n['role'] in ('restrictive','additive','limit','coordination_or_comitative') for n in nodes): reasons.append('scope_ambiguous')
    for i,n in enumerate(nodes):
        n['id']=i
        n['status']='tentative' if reasons else 'heuristic'
    if pred and not reasons:
        root=nodes[-1]['id']; edges=[{'head':root,'dependent':n['id'],'relation':n['role'],'status':'heuristic'} for n in nodes[:-1]]
    else: root=None
    for n in nodes+raw:
        for key in ('start','end','marker_start'):
            if key in n: n[key]+=offset
    return {'status':'heuristic_graph' if root is not None else 'abstained','reasons':reasons,'nodes':nodes,'edges':edges,'root':root,'surface_eojeol':raw,'semantic_equivalence_verified':False,'trained_dependency_parser':False}


@lru_cache(maxsize=1)
def _kiwi():
    from kiwipiepy import Kiwi
    return Kiwi()


def morphology(text,backend='auto'):
    if backend not in ('auto','surface','kiwi'): raise ValueError('unsupported morphology backend')
    warning=None
    if backend!='surface':
        try:
            items=_kiwi().tokenize(text)
            return {'backend':'kiwi','status':'ok','tokens':[{'form':t.form,'tag':t.tag,'start':t.start,'end':t.start+t.len,'surface':text[t.start:t.start+t.len]} for t in items]}
        except Exception as exc:
            warning='Kiwi unavailable: '+type(exc).__name__
            if backend=='kiwi': return {'backend':'kiwi','status':'unavailable','warning':warning,'tokens':[]}
    return {'backend':'surface','status':'fallback' if warning else 'ok','warning':warning,'tokens':[{'form':m.group(),'tag':None,'start':m.start(),'end':m.end(),'surface':m.group()} for m in TOKEN.finditer(text)],'note':'surface spans only; not POS-tagged morphemes'}


def analyze_document(text,backend='auto'):
    units,_=analyze(text)
    parsed=[]
    for u in units:
        graph=analyze_clause(u.text,u.start)
        if u.protected:
            # Provide spans for inspection, but do not assert a relation graph for protected text.
            graph.update(status='abstained',edges=[],root=None,reasons=list(dict.fromkeys(graph['reasons']+['protected_unit'])))
            for n in graph['nodes']: n['status']='tentative'
        parsed.append({'unit':u.id,'start':u.start,'end':u.end,**graph})
    return {'morphology':morphology(text,backend),'dependency_backend':'bounded_case_heuristic','units':parsed,'summary':{'units':len(parsed),'heuristic_graphs':sum(p['status']=='heuristic_graph' for p in parsed),'abstained':sum(p['status']=='abstained' for p in parsed)},'offset_unit':'unicode_codepoint','semantic_equivalence_verified':False}


if __name__=='__main__':
    import argparse, json
    from pathlib import Path
    cli=argparse.ArgumentParser(description='HWT Korean analysis (heuristic graph, optional Kiwi)')
    src=cli.add_mutually_exclusive_group(required=True)
    src.add_argument('--text'); src.add_argument('--file',type=Path)
    cli.add_argument('--backend',choices=('auto','surface','kiwi'),default='auto')
    args=cli.parse_args()
    text=args.text if args.text is not None else args.file.read_text(encoding='utf-8')
    from .unified import validate_text
    validate_text(text)
    print(json.dumps(analyze_document(text,args.backend),ensure_ascii=False,indent=2))
