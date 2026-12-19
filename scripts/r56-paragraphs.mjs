// Runs in the same private, offline interpreter as the supplied R56 modules.
// The normal sentence-level edit list stays available as an independent choice.
export const paragraphBridge = String.raw`
@lru_cache(None)
def paragraph_tokens(tag,index):
    from clre import structure47 as d
    _,roles,plans=d.forms47[tag]
    tokens=d.decode(tag,tuple(roles),index)
    expected=['#'+str(roles.index(z[1:])) if z.startswith('@') else z for z in plans[index].split()]
    return tokens if tokens==expected else []

@lru_cache(None)
def compact_modifier():
    # Require an actual decoder pair differing only in the possessive marker.
    # Never transfer nouns or predicates from a vocabulary example.
    from clre import transformer11 as t,transformer15
    net,meta=transformer15.load()
    for key in meta['sources']:
        if not re.fullmatch(r'[가-힣]+의 [가-힣]+',key):continue
        ids=net.generate(t.pad([t.source_ids([key],meta)]),32)[0]
        if t.unpack(ids,[key],meta)==[key.replace('의 ',' ')]:return True
    return False

@lru_cache(None)
def clause_separator():
    # Reuse the actual decoded connective boundary, never a training sentence.
    from clre import review45 as r
    _,roles,variants=r.forms45['결합']
    tokens=r.decode('결합',tuple(roles),0)
    expected=['#'+str(roles.index(t[1:])) if t.startswith('@') else t for t in variants[0].split()]
    if tokens==expected and '했고' in tokens:
        k=tokens.index('했고')
        if tokens[k:k+3]==['했고',',','_']:return tokens[k][-1]+tokens[k+1]+' '

def discourse_options(source,units,genre,patch):
    """Use R56's decoded clause boundaries with copied predicates and arguments."""
    from clre import style_core,flow17
    sep=clause_separator()
    pair=paragraph_tokens('병렬작업',1)
    if not sep or '했고' not in pair:return
    def clause(s):
        return (re.fullmatch(r'[가-힣0-9 ]+\.',s) and not style_core.SCOPE.search(s)
            and not re.search(r'없|않|못|아니|불가|금지|필수|계획|예정|해야|(?:^| )안 |다만|따라서|그러나|그런데|하지만|반면|그렇|먼저|이후|이전|다음과 같은|문구|기로 |인용|의견|라고 |다고 |경우|으면 |다면 |며 |기 위해 | (?:전|후)에 ',s))
    past=r'(?<=[했왔갔웠렸졌샀줬봤냈었았췄됐썼켰])(?:습니다|다)\.$'
    for i,left in enumerate(units):
        s=left['text']
        pos=left['start']
        if not re.fullmatch(r'[가-힣0-9 ]+\.',s) or style_core.SCOPE.search(s):continue
        # Split a completed compound action only at a second, explicit clause.
        if len(s)>=36 and clause(s) and s.endswith('습니다.'):
            for m in re.finditer(r'(?<=[가-힣])(?:했|었|았|렸|졌)고 (?=[가-힣]{1,9}(?:이|가|은|는|을|를) )',s):
                if min(m.start(),len(s)-m.end())>=12 and re.search(past,s):
                    word=s[m.end():].split()[0]
                    ending=next((forms[0].replace('{1}','') for kind,pattern,forms in engine.forms53
                                 if kind=='병렬 분리' and re.fullmatch(pattern,m[0])),None)
                    if not ending:continue
                    yield patch(left,left,pos+m.start()+1,pos+m.end()+len(word),ending+word,
                                'flow_break','두 절의 주제가 달라지는 지점에서 문장을 나눴어요.')
        if i+1>=len(units):continue
        right=units[i+1]
        t=right['text']
        if (source[left['end']:right['start']]!=' ' or not clause(s) or not clause(t)
            or len(s)+len(t)>75 or min(len(s),len(t))<11 or s==t):continue
        if re.search(r'고 |지만 |다고 |는지 |면서 ',s) or '고 ' in t:continue
        if not re.search(r'[을를] ',s+' '+t) and genre!='academic':continue
        if '때문' in s+t or re.match('그 결과|이에 따라|따라서|다음 |앞으로|향후|그 뒤',t):continue
        roles=(flow17.role(s),flow17.role(t))
        if '계획' in roles or roles==('결과','배경'):continue
        end=re.search(past,s)
        # Do not collapse an intervening action or change its tense.
        if end and t.endswith(end[0]) and re.search(past,t):
            a=pos+end.start()
            join=sep
        elif (genre=='business' and s.endswith('합니다.') and t.endswith('니다.') and not t.endswith(('습니다.','입니다.'))
              and any(t.endswith('하며') for t in paragraph_tokens('경력성과',1))):
            a=left['end']-4
            join='하며'+sep[1:]
        else:continue
        head=t.split()[0]
        yield patch(left,right,a,right['start']+len(head),join+head,'flow_pair',
                    '이어지는 두 서술을 원래 순서와 시제에 맞춰 한 문장으로 묶었어요.')
        # The parallel decoder also licenses a short coordination without
        # a pause. Keep the standard validators, including sem10, for it.
        if (end and genre in ('general','resume') and len(s)+len(t)<=48
            and roles[0]==roles[1] and not head.endswith(('은','는','이','가'))
            and pair[pair.index('했고')+1:][:1]==['_']):
            yield patch(left,right,a,right['start']+len(head), '고 '+head,'flow_short',
                        '짧은 두 행동을 한 호흡으로 연결했어요.')

def register_score(units,genre,changes):
    """Rank only approved plans, using the roles of both original clauses."""
    from clre import flow17
    lines={row['n']:row['text'] for row in units}
    score=0
    for e in changes:
        left,right=lines[e['n']],lines[e['last']]
        if e['rule'].startswith('clause_'):
            score+=4
            continue
        if e['n']==e['last']:
            # Prefer a complete action/purpose split over a series of
            # small changes when both have passed the same paragraph checks.
            if e['rule']=='layout_purpose':score+=7
            if e['rule']=='layout_anchor':score+=1.6
            if genre in ('academic','business') and e['rule']=='transformer15_dimension':score+=1
            if genre=='resume' and e['rule']=='decoder47_adverb':score+=1
            if genre=='general' and e['rule']=='flow_break':score+=1
            continue
        roles=flow17.role(left),flow17.role(right)
        length=len(left)+len(right)+len(e['replacement'])-len(e['original'])
        if genre=='academic':
            # Keep a method separate from its finding or interpretation.
            # A generic past ending can obscure the boundary for flow17.
            if re.match(r'(?:(?:이|그|해당|연구|관찰|실험|측정|조사|분석) )?(?:결과|결론|시사점|한계)(?:는|은|가|이|를|을|로|에서|도| )',right):
                return -5
            method=r'(측정|기록|조사|비교|수집|확인|분석|산출|검토|분류|설정|유지)했(?:다|습니다)\.$'
            methods=[bool(re.search(method,x)) for x in (left,right)]
            if methods[0]!=methods[1] or ('결과' in roles and roles[0]!=roles[1]):score-=6
            elif all(methods):score+=2
        elif genre=='business':
            score+=1 if roles[0]==roles[1] or e['rule']=='decoder47_nominal' else -1
        elif genre=='resume':
            if '행동' in roles:score+=1
            if roles==('행동','결과'):score+=1
        elif genre=='general':
            if e['rule']=='flow_short':score+=1
            if roles[0]!=roles[1]:score-=1
        score-=max(0,length-{'general':48,'resume':62,'business':56,'academic':72}.get(genre,60))/6
    return score

def prose_options(source,units,genre,patch):
    from clre import paragraph18,style_core,korean_nlp as ko
    separator=clause_separator()
    def plain(s):
        return re.fullmatch(r'[가-힣 ]+\.',s) and not style_core.SCOPE.search(s)
    def safe_clause(s):
        return plain(s) and not (re.search(engine.guard,s) or paragraph18.RISK.search(s))
    for i,row in enumerate(units):
        s=row['text']
        pos=row['start']
        if not plain(s):continue
        # A comma alone must not change any lexical token or move negation.
        if separator and len(s)>=34:
            for m in re.finditer(r'(?<=[가-힣])(?:하|했|았|었)고 ',s):
                if (min(m.start(),len(s)-m.end())>=12 and
                    not re.match(r'(?:남은|난 |나서|있는|있[어습]|싶|자 |말)',s[m.end():])):
                    yield patch(row,row,pos+m.start()+1,pos+m.end(),separator,
                                'decoder42_pause','긴 문장에서 두 절의 경계를 쉼표로 구분했어요.')
        if re.search(engine.guard,s):continue
        # Reuse the decoded order of place/time slots only when both
        # attach to the one finite action. Avoid relative-clause scope.
        if genre in ('resume','general') and '#1' in paragraph_tokens('시간배치',1):
            m=re.match(r'(?:저는 )?(매일|매주|매달|매년|지난달|오늘|어제) ([가-힣]{2,8}에서) [가-힣]{2,10}[을를] (?:확인|검토|조사|분석|측정|기록|정리|점검|비교)했습니다\.$',s)
            if m:
                yield patch(row,row,pos+m.start(1),pos+m.end(2),m[2]+' '+m[1],
                            'decoder47_schedule','장소를 먼저 제시하고 작업 시점을 뒤에 놓았어요.')
        if genre in ('resume','business'):
            for m in re.finditer(r'(?<!\S)([가-힣]{2,8}(?:관|센터|장|점|실))의 ((?:대출|예약|판매|접수|관리|결제|재고|물류|안내) (?:시스템|절차|기록|내역|방식|기능)[을를이가은는]) ',s):
                if compact_modifier():
                    yield patch(row,row,pos+m.start(),pos+m.end(2),m[1]+' '+m[2],
                                'transformer15_process','운영 장소와 업무 항목을 간결하게 묶었어요.')
        # Keep a single manner adverb and its bare object inside one
        # predicate frame. No comparative, modifier or scope change.
        for m in re.finditer(r'(?<!\S)(직접|함께|다시|따로|잠시) ([가-힣]{1,7}[을를]) (?=[가-힣]{1,9}(?:습니다|니다|했다|기로|는 (?:장면|모습|과정)))',s):
            if (m[1] in ko.ADVERBS and (ko._particle(m[2]) or [None])[-1]=='object'
                and '#2' in paragraph_tokens('우선가치',1)):
                yield patch(row,row,pos+m.start(),pos+m.end(),m[2]+' '+m[1]+' ','decoder47_adverb',
                            '행동을 꾸미는 말을 동사 가까이 옮겼어요.')
        if genre in ('general','resume') and '#1' in paragraph_tokens('시간배치',1):
            m=re.match(r'(다시|직접|함께|따로) ([가-힣]{2,7}(?:으로|에|에서)) (?=[가-힣]{1,7}습니다\.$)',s)
            if m and m[1] in ko.ADVERBS:
                yield patch(row,row,pos,pos+m.end(),m[2]+' '+m[1]+' ','decoder47_place',
                            '장소를 먼저 밝히고 부사를 동사 가까이 옮겼어요.')
        # Limit noun compression to measurement labels and period modifiers.
        for m in re.finditer(r'(?<!\S)([가-힣]{2,6})의 (길이|너비|높이|방향|종류|수량|규모|위치|가격|온도|속도|크기|면적|밀도|표면|비용|기간|사업|체류|이동)(와|과|은|는|이|가|을|를|도)? ',s):
            if m[2]=='사업':
                if m[1] not in ('분기','연도','반기') or m[3]:continue
            elif m[2] in ('이동','체류'):
                if not m[1].endswith(('자','객')) or not re.match('시간|경로|거리',s[m.end():]):continue
            elif not m[3] or m[1].endswith(('님','씨','팀','회사','본인','저희','자','객')):continue
            if compact_modifier():
                yield patch(row,row,pos+m.start(),pos+m.end()-1,m[1]+' '+m[2]+(m[3] or ''),'transformer15_dimension',
                            '대상과 항목을 한 단위로 읽도록 조사를 줄였어요.')
        if not separator or i+1==len(units):continue
        right=units[i+1]
        b=right['text']
        if (source[row['end']:right['start']]!=' ' or len(s)+len(b)>84 or b==s
            or not safe_clause(b) or re.search(r'다만|따라서|하지만|그런데|그러나|이후|먼저|문구|의견|다고 |라고 |않|고,',s+b)):continue
        # Two completed events only. Both past-tense syllables are copied.
        end=re.search(r'(?<=[했왔갔웠렸졌샀줬봤냈었았])(?:습니다|다)\.$',s)
        head=b.split(' ',1)[0]
        topic=re.match(r'(?:[가-힣]+ ){0,3}[가-힣]+(?:에는|에서는|은|는) ',b)
        if (end and safe_clause(s) and b.endswith(end[0]) and re.search(r'[했왔갔웠렸졌샀줬봤냈었았](?:습니다|다)\.$',b)
            and topic and '했고' in paragraph_tokens('병렬작업',1)):
            yield patch(row,right,pos+end.start(),right['start']+len(head),separator+head,
                        'decoder47_parallel','두 문장의 시제와 순서를 유지하면서 이어지는 내용을 연결했어요.')
        if (genre=='business' and s.endswith('입니다.') and b.endswith('입니다.') and topic
            and '입니다' in paragraph_tokens('경력성과',0)
            and any(t.endswith('하며') for t in paragraph_tokens('경력성과',1))):
            yield patch(row,right,row['end']-4,right['start']+len(head),'이며'+separator[1:]+head,
                        'decoder47_nominal','연속된 두 설명에서 반복되는 종결 표현을 줄였어요.')
            # The final nominal predicate (including a stated plan) stays
            # intact. Check all preceding material for risk independently.
            subject=s.removesuffix(' 계획입니다.')
            if ('하고' in paragraph_tokens('병렬작업',0) and len(s)+len(b)<=72
                and safe_clause(subject+'.' if subject!=s else s)):
                yield patch(row,right,row['end']-4,right['start']+len(head),'이'+separator+head,
                            'decoder47_coord','관련된 두 설명에 같은 종결 표현을 한 번만 썼어요.')

@lru_cache(None)
def purpose_order():
    # Match the two independent R56 decoders before generalizing their
    # action slot to other completed predicates. Never fabricate a verb.
    from clre import review45
    _,roles,plans=review45.forms45['이유']
    words=review45.decode('이유',tuple(roles),1)
    if words!=['#'+str(roles.index(x[1:])) if x.startswith('@') else x for x in plans[1].split()]:return
    other=paragraph_tokens('목적전개',0)
    tail=['.','_','#0','기','_','위해서였습니다','.']
    if words==['#1','했습니다']+tail and other==['#1','_','#2','했습니다']+tail:
        return ''.join(tail[3:]).replace('_',' ')

def structural(e):
    return (e['n']!=e['last'] or e['rule'] in ('clause_subject','clause_topic')
            or e['original'].count('.')!=e['replacement'].count('.'))

def topic_frame(s):
    # Only topicalize a definite object of a single collaborative action.
    # Keep the complete relative clause, companion, head noun and predicate.
    from clre import korean_nlp as ko
    m=re.fullmatch(r'((?:동료|친구|담당자|연구원|팀원|개발자|직원|학생|교사|전문가)들?(?: (?:한|두|세|네|[0-9]+) 명)?[과와] 함께) (.{3,40}는 [가-힣]{2,7})([을를]) (만들었습니다|작성했습니다|개발했습니다|설계했습니다)',s)
    if not m or re.search(r'고 |며 |때 |이 |가 |[과와] |함께 |같이 |에서의 |[은는] .+는 ',m[2]):return
    if m[3]!=('을' if ko._coda(m[2]) else '를'):return
    noun=m[2]+('은' if ko._coda(m[2]) else '는')
    if (ko._particle(noun.split()[-1]) or [None])[-1]=='topic':
        return noun+' '+m[1]+' '+m[4]

def past_step(stem):
    # R56's consonant-final regular past forms. Exclude contractions,
    # simultaneous actions and auxiliaries such as "놓고 있다".
    from clre import korean_nlp as ko
    if stem not in ('적','읽','먹','입','접','닫','받','잡','찾','담'):return
    exemplar='받았습니다' if (ord(stem)-44032)//28%21 in (0,8) else '읽었습니다'
    return stem+ko.IRREGULAR[exemplar][1]+'. '

def clause_options(source,units,genre,patch):
    from clre import korean_nlp as ko,style_core
    sep=clause_separator()
    pair=paragraph_tokens('병렬작업',1)
    if not sep or '했고' not in pair or '함께' not in ko.ADVERBS:return
    split=paragraph_tokens('접속분리',0)
    parallel=any(t.endswith('하며') for t in paragraph_tokens('경력성과',1))
    def plain(s):
        return (re.fullmatch(r'[가-힣0-9 ]+\.',s) and not style_core.SCOPE.search(s)
            and not re.search(r'경우|만약|해야|조건|금지|예외|반면|따라서|그러나|하지만|겠|예정|계획|결과로|없|못|아니|다만|다고 |라고 |가능|기 위해|[으라하]면 |다면 |의견|기 전|한 뒤|인용|이후|먼저|그러면|때문|지만 |그 결과|(?:^| )안 |다음과 같은',s))
    for i,row in enumerate(units):
        other=units[i+1] if i+1<len(units) else None
        s=row['text']
        if not plain(s) or '않' in s or re.search(engine.guard,s):continue
        # A pair of overt topics with present predicates. Transfer only
        # the decoded boundary, leaving both subjects and the entire
        # second statement in place. Exclude conditions and shared times.
        if (genre in ('business','academic') and '합니다' in paragraph_tokens('단계전개',0)
            and not re.search(r'기간|마다|지난|다음|이전|이번|오늘|내일|^(?:매일|매주|매월|매년)|하면서|따라 |위해 |후에 |고 나',s)):
            m=re.fullmatch(r'((?:[가-힣]+ ){0,3}[가-힣]+[은는]) (?:[가-힣0-9]+ ){1,4}[가-힣]{2,6}(하고) ((?:[가-힣]+ ){0,2}[가-힣]+[은는]) (?:[가-힣0-9]+ ){1,6}[가-힣]+합니다\.',s)
            if (m and m[1]!=m[3] and s[:m.start(2)].split()[-1] in (set(ko.STEMS)|{'제한','유지','배정','지급','보장'})
                and all((ko._particle(m[k].split()[-1]) or [None])[-1]=='topic' for k in (1,3))):
                yield patch(row,row,row['start']+m.start(2),row['start']+m.end(3),'합니다. '+m[3],
                            'clause_parallel','서로 다른 두 주제의 서술을 같은 시제로 나눴어요.')
        if genre=='resume':
            topic=topic_frame(s[:-1])
            if topic:
                yield patch(row,row,row['start'],row['end']-1,topic,'clause_topic',
                            '협업 결과를 문장의 주제로 삼고 함께한 사람과 동작을 붙였어요.')
        if genre=='academic' and '입니다' in paragraph_tokens('경력성과',0):
            # An explicit definition with a counted set, not an arbitrary
            # "A is B" assertion (which need not be reversible).
            m=re.fullmatch(r'((?:조사|연구|분석|관찰|측정|평가) 대상)은 (.{5,38} (?:한|두|세|네|다섯|여섯|[0-9]+) (?:지역|구간|집단|항목|기관|곳|명|건|개))이다\.',s)
            if m and not re.search(r'한정|제외|일부|전부|또는|및 |[을를] ',s):
                target=m[2]+('이' if ko._coda(m[2]) else '가')+' '+m[1]+'이다'
                yield patch(row,row,row['start'],row['end']-1,target,'clause_subject',
                            '대상의 특징과 수량을 주어로 두고 무엇을 조사했는지 밝혔어요.')
        if genre=='general' and '했습니다' in split and s.count('고 ')==1:
            m=re.search(r'(?<!\S)([가-힣])고 (잠시|곧|바로|이어서) ',s)
            if (m and past_step(m[1]) and re.search(r'[을를] ',s[:m.start()])
                and re.fullmatch(r'[가-힣]{1,8}[을를] [가-힣]{1,6}[았었했]습니다\.',s[m.end():])):
                yield patch(row,row,row['start']+m.start(),row['start']+m.end(),past_step(m[1])+m[2]+' ',
                            'clause_steps','두 동작을 원래 순서대로 나누어 썼어요.')
        if not other or source[row['end']:other['start']]!=' ':continue
        b=other['text']
        if not plain(b) or s==b:continue
        # Permit longer action pairs only when the second is explicitly
        # additive or explains the purpose of that same work. Keep the
        # subject, all modifiers and the second sentence intact.
        related=(genre=='resume' and re.search(r'(?:도 |도록 )',b)
                 and re.search(r'[을를] ',s) and not re.search(r'지만 |때문|니까 |므로 |따라서 ',s+b))
        definition=genre=='academic' and re.match(r'(?:조사|연구|분석|관찰|측정|평가) 대상은 ',s)
        if len(s)+len(b)>(104 if related else 90 if definition else 77) or ('고 ' in s and not related):continue
        # An embedded negative manner clause must stay entirely in the
        # untouched second sentence. Never move or negate its predicate.
        if any(hit[0]!='않' for hit in re.finditer(engine.guard,b)):continue
        if '않' in b and (genre!='general' or not re.search(r'지 않고 [가-힣 ]+[았었]습니다\.$',b)
                          or b.count('않')!=1):continue
        def join(n,value,kind):
            # Include the following token in both spans. The member API
            # requires an edit to touch every sentence it claims.
            head=b.split(' ',1)[0]
            return patch(row,other,row['end']-n,other['start']+len(head),value+head,'clause_'+kind,
                         '두 문장의 주제와 시제를 유지하며 연결했어요.')
        if genre=='academic' and re.search(r'(분석|비교|측정|조사)했다\.$',s) and re.search(r'에는 .*보다 .*?[았었]다\.$',b):
            yield join(2,sep,'report')
            yield join(2,sep[0]+' ','report')
            if parallel:yield join(2,'으며, ','report')
        # A study definition has an explicit topic. Do not attach an
        # implicit experimental action to the object being defined.
        if genre=='academic' and parallel and re.match(r'(?:조사|연구|분석|관찰|측정|평가) 대상은 ',s) and s.endswith('이다.'):
            if re.match(r'(?:[가-힣]+ )?(?:연구진|연구자|연구원|조사자|조사팀)[은는이가] ',b) and b.endswith('다.'):
                yield join(3,'이며, ','definition')
                yield join(3,'이'+sep,'definition')
        if genre=='academic' and re.search(r'(분석|비교|측정|조사)했다\.$',s) and re.match(r'(?:조사|연구|분석|관찰|측정|평가) 대상은 .+이다\.$',b):
            yield join(2,sep,'definition')
            if parallel:yield join(2,'으며, ','definition')
        if genre=='business' and s.endswith('합니다.') and re.search(r'에게는 ',b) and b.endswith('니다.') and parallel:
            yield join(4,'하며 ','work')
            yield join(4,'하며'+sep[1:],'work')
            if '하고' in paragraph_tokens('병렬작업',0):
                yield join(4,'하'+sep,'work')
                yield join(4,'하'+sep[0]+' ','work')
        if genre in ('resume','general','business') and re.search(r'[했었았갔왔렸졌썼웠냈겼]습니다\.$',s) and re.search(r'[했었았갔왔렸졌썼웠냈겼]습니다\.$',b):
            if not re.search(r'[을를] ',s+' '+b):continue
            if genre=='business' and not (s.endswith('했습니다.') and b.endswith('했습니다.')):continue
            yield join(4,sep,'event')
            yield join(4,sep[0]+' ','event')
            if parallel:yield join(4,'으며'+sep[1:],'event')
            if parallel and genre!='general':yield join(4,'으며 ','event')

schedule=r'(?:매주 [월화수목금토일]요일에|(?:매일 |매주 [월화수목금토일]요일 )?(?:오전|오후) [0-9]{1,2}시(?: [0-9]{1,2}분)?에|매달 [0-9]{1,2}일에)'

def phrase_options(units,genre,patch,extended=False):
    """Project R56's decoded adjunct/argument orders onto adjacent phrases.
    No lexical substitutions. The source particles travel with their nouns."""
    from clre import korean_nlp as ko,style_core
    def role(word):
        return (ko._particle(word.split()[-1]) or [None])[-1]
    def participant(word):
        return re.search(r'(?:동료|친구|담당자|관계자|팀원|직원|직원분|연구원|연구진|가족|선생님|학생|파트너|팀|사람|회원|이웃|개발자|전문가|부모님|교수|교사)들?$',word)
    order=paragraph_tokens('시간배치',1)
    compare=paragraph_tokens('선택기준',0)
    if order[2:5]!=['#1','_','#0'] or not clause_separator():return
    for row in units:
        s=row['text']
        if (not re.fullmatch(r'[가-힣0-9 ]{12,100}\.',s) or re.search(engine.guard,s)
            or style_core.SCOPE.search(s) or re.search(r'지만 |고자 |기 위해 |해야 |다면 |으면 |라고 |다고 |않|없|못|아니|오직 |다만 |먼저 |(?:^| )안 ',s)):continue
        def swap(m,rule,reason):
            a,b=m.span(1)[0],m.span(2)[1]
            return patch(row,row,row['start']+a,row['start']+b,m[2]+' '+m[1],'layout_'+rule,reason)
        if extended:
            # R47 time/place slots. Only move a complete dated phrase and
            # only in a single finite clause. Never move a bare number.
            m=re.fullmatch(r'(?:[가-힣]{2,8}[은는] )?((?:[가-힣]{1,7} ){0,2}[가-힣]{2,9}에서) ('+schedule+r') (?:[가-힣]{1,9}[을를] )?[가-힣]{1,10}(?:니다|했다|었다|았다)\.',s)
            if (m and not re.search(r'[은는이가을를] |부터 |까지 |마다 ',m[1])
                and role(m[1])=='location_or_source'):
                yield swap(m,'schedule','일정을 먼저 밝히고 장소를 행동 가까이에 두었어요.')
        # A companion and a frequency share the same event.
        m=re.match(r'(매주|매달|매일|매년|매번) ([가-힣]{2,8}[과와]) ',s)
        if (m and participant(m[2][:-1]) and role(m[2])=='coordination_or_comitative'
            and not re.search(r'(?:^| )또는 |및 |그리고 |[과와] [가-힣]+[을를이가은는] ',s)):
            yield swap(m,'companion','함께한 사람을 먼저 밝히고 빈도를 행동 가까이에 두었어요.')
        # A simple object can exchange places with an adjacent count.
        for m in re.finditer(r'(?<!\S)([가-힣]{2,8}[을를]) ((?:여러|한|두|세|네|몇|[0-9]+) (?:번|차례)) (?=[가-힣]{2,8}(?:했|하|한|합))',s):
            if role(m[1])=='object':
                yield swap(m,'count','횟수를 앞에 두고 동작과 그 대상을 붙여 썼어요.')
        # Attach a joint participant to the final production verb, never
        # to a nested subject, relative-clause participant or condition.
        if '함께' in ko.ADVERBS:
            m=re.fullmatch(r'([가-힣]{2,8}(?: (?:한|두|세|네|[0-9]+) 명)?[과와] 함께) (.{3,42}[을를]) (?:만들었|작성했|제작했|개발했|설계했|정리했|준비했)습니다\.',s)
            if (m and participant(m[1][:-4].split()[0])
                and role(m[2])=='object' and role(m[1][:-3])=='coordination_or_comitative'
                and not re.search(r'고 |며 |때 |이 |가 |[과와] |함께 |같이 |에서의 ',m[2])):
                yield swap(m,'joint','함께한 사람과 최종 행동을 한곳에 모았어요.')
        # A recurring period can be adjacent to a joint participant or
        # to a role with an explicit dative subject. Retain both particles.
        if genre in ('business','academic'):
            m=re.search(r'(?<!\S)((?:[가-힣]{1,6}마다|매주|매년|매월|매달)) ([가-힣]{2,7}[과와] 함께) [가-힣]{2,8}(?:합니다|했습니다|했다)\.$',s)
            if m and participant(m[2][:-4]) and role(m[2][:-3])=='coordination_or_comitative':
                yield swap(m,'interval','검토 주기를 해당 행동 앞에 놓았어요.')
            m=re.match(r'((?:[가-힣]{1,6} )?[가-힣]{2,7}에게는) ([가-힣]{2,7}[을를] [가-힣]{2,7}한 다음 날) ',s)
            if m and len(re.findall(r'에게',s))==1:
                yield swap(m,'date','행동의 기준일을 먼저 밝히고 대상을 이어 썼어요.')
            m=re.match(r'([가-힣]{2,8}[은는]) ([가-힣]{2,6}마다) ',s)
            if m and participant(m[1][:-1]) and role(m[1])=='topic' and re.search('(?:정|선정|선택|지정|측정|확인|배치|기록|조사|검토)했다[.]$',s):
                yield swap(m,'unit','각 단위에 공통으로 적용된 절차를 드러냈어요.')
        # Comparison standard and measured subject, both with their original case.
        if genre=='academic' and '#2' in compare and '보다' in compare:
            m=re.fullmatch(r'[가-힣]{2,8}에는 (.{4,34}[이가]) ((?:다른|이전|같은|나머지|기존) [가-힣]{1,8}보다) (?:높|낮|많|적|길|짧|넓|좁)았다\.',s)
            if m and role(m[1])=='subject' and not re.search('보다|[을를] |[이가] (?!있는 )',m[1]):
                yield swap(m,'standard','비교 기준을 먼저 밝히고 측정 항목과 결과를 이어 썼어요.')
        # Preserve a single predicate and all particles when foregrounding
        # the action's setting or instrument inside the clause.
        m=re.match(r'(?:[가-힣]{1,10}[은는] )?([가-힣]{2,8}[을를]) ((?:[가-힣]{1,7} )?[가-힣]{2,8}(?:으로|에서|에)) (?=[가-힣]{2,9}(?:합니다|했다|했습니다)\.$)',s)
        if m and role(m[1])=='object' and role(m[2]) in ('location_or_source','time_or_location','oblique'):
            yield swap(m,'setting','장소나 수단을 먼저 쓰고 목적어와 서술어를 붙였어요.')
        if genre in ('general','resume'):
            m=re.search(r'(?<!\S)([가-힣]{2,8}[이가]) (자꾸|점점|서서히|빠르게|천천히) (?=[가-힣]{1,7}(?:졌|됐|았|었)습니다\.$)',s)
            if m and role(m[1])=='subject' and s[:m.start()].endswith(('느라 ','면서 ','에는 ','에서 ','마다 ','되자 ','갈수록 ')):
                yield swap(m,'pace','변화의 양상을 먼저 제시해 문장의 리듬을 다듬었어요.')
        if genre in ('academic','business') and compact_modifier():
            for m in re.finditer(r'(?<!\S)([가-힣]{2,7}) 간의 (차이|관계|거리|간격|비율|비교|격차|협력|교류)([은는이가을를]) ',s):
                yield patch(row,row,row['start']+m.start(),row['start']+m.end()-1,
                            m[1]+' 간 '+m[2]+m[3],'layout_relation','비교하는 대상과 항목을 간결하게 묶었어요.')

def layout_options(units,genre,patch):
    from clre import style_core,structure47,korean_nlp as ko
    timed=paragraph_tokens('시간배치',0)
    place=paragraph_tokens('시간배치',1)
    for row in units:
        s=row['text']
        if not re.fullmatch(r'[가-힣0-9 ]{10,110}\.',s):continue
        if re.search(r'않|없|불가|금지|아니|경우|라고 |다고 |지 못|다면 |으면 |(?:^| )안 ',s):continue
        start=row['start']
        def part(a,b,target,rule,description):
            return patch(row,row,start+a,start+b,target,rule,description)
        if style_core.SCOPE.search(s) or re.search(engine.guard,s):continue
        # Apply full R47 frames even if the cadence metric is already zero.
        for tag,_,target in structure47.candidates(s,False):
            if tag in ('접속분리','목적전개','시간배치','단계전개'):
                yield part(0,len(s),target,'layout_frame',tag+' 구조로 문장의 흐름을 정리했어요.')
        if (genre in ('resume','general') and len(s)>=32 and s.count('기 위해 ')==1
            and not re.search(r'^(?:[가-힣]{1,10}(?:은|는|에서|부터|에게) )|(?:계획|예정|목표|가능|필요|의무|대신|반드시|해야|만약|오직|다만|먼저|나중|이후|이전)',s)):
            m=re.fullmatch(r'(.{7,60})기 위해 (.{9,56}(?:했|봤|았|었|렸|갔|왔|썼|냈)습니다\.)',s)
            if m and not re.search(r'하고 |지만 |고자 |(?:저는|우리는|제가|그는) |해야 |(?:이|가) .*기 위해 .*?(?:이|가) ',s):
                tail=purpose_order()
                if tail:
                    yield part(0,len(s),m[2]+' '+m[1]+tail,'layout_purpose','행동을 먼저 쓰고 그 목적을 다음 문장에 밝혔어요.')
        if genre in ('resume','general') and len(s)>=32 and s.endswith('습니다.'):
            for kind,pattern,forms in engine.forms53:
                if kind!='관찰과 결과':continue
                m=re.search(pattern,s)
                if not m:
                    # A ha-verb keeps its lexical stem in both forms.
                    m=re.search(r'(해) 보니 ',s)
                    if m and not any(re.fullmatch(pattern,w+'해 보니 ') for w in ('비교','확인','정리')):continue
                if m and m.start()>=10 and len(s)-m.end()>=12 and s[m.end():].count(' '):
                    yield part(m.start(),m.end(),forms[1].replace('{1}',m[1]),'layout_observe',
                               '먼저 해 본 행동과 그 결과가 이어지도록 다듬었어요.')
        # Reorder complete adjacent slots only. All particles stay attached
        # and the second clause cannot acquire the time of the first.
        if not (timed[:3]==['#0','_','저는'] and place[2:5]==['#1','_','#0']):continue
        if re.search(r'고 |지만 |면서 |위해 |할 때 |(?:이|가) .*?(?:이|가) ',s):continue
        # Match the entire schedule before trying a shorter frequency.
        # A partial match must not separate a weekday or clock time.
        m=re.match(r'((?:[가-힣]{1,8} ){0,3}[가-힣]{2,8}(?:은|는|이|가)) ('+schedule+
                   r'|(?:[가-힣]{1,6} )?기간 내내|매일|매주|매달|매년|[가-힣]{1,4}마다|[가-힣]{2,6}에서) ',s)
        if (m and (ko._particle(m[1].split()[-1]) or [None])[-1] in ('subject','topic')
            and not re.match(r'(?:[월화수목금토일]요일|오전|오후|[0-9])',s[m.end():])
            and not m[1].endswith(('에는','에서는','로는','에게는','하는','있는','이라는'))
            and not re.search(r'했던 |하는 |어진 |있는 |하는데 |(?:된|는|을|를|에서) ',m[1])
            and not re.match('다음 |같은 |지난 ',m[1])
            and re.search(r'(?:했다|했습니다|합니다|였다|었습니다)\.$',s)):
            yield part(0,m.end(2),m[2]+' '+m[1],'layout_anchor','시점이나 장소를 앞에 두고 주제를 이어 썼어요.')
        m=re.match(r'([가-힣]{2,7}(?:을|를)) ([가-힣]{2,7}(?:에|에서|별로|으로)) ',s)
        if (m and (ko._particle(m[1]) or [None])[-1]=='object'
            and not ko.COMPLEX.search(s) and re.fullmatch(r'[가-힣]{2,10}(?:했다|했습니다|합니다)\.',s[m.end():])):
            yield part(0,m.end(2),m[2]+' '+m[1],'layout_object','상황을 먼저 제시하고 목적어를 동사에 가깝게 두었어요.')

def style_options(units,genre,patch,extended=False):
    """Use individual R56 phrase paths even when the document lattice
    rejected a combined edit. Preserve the original complements and tense."""
    from clre import gen30,unified_editorial as u,style_core
    for row in units:
        s=row['text']
        # A lexical adverb ending in -없이 isn't a negative predicate.
        # Preserve the entire adverb in all source/target checks below.
        guard=re.sub(r'(?<!\S)(?:끊임|변함|어김|아낌)없이 ', ' ',s)
        if (len(s)>180 or not re.fullmatch(r'[가-힣 ,]+\.',s)
            or style_core.SCOPE.search(s) or re.search(engine.guard,guard)
            or re.search(r'때문|아니|따라서|결과로|다고 |라고 |다면 |경우|반면|하지만',s)):continue
        def part(a,b,v,rule,why):
            return patch(row,row,row['start']+a,row['start']+b,v,rule,why)
        if not extended and not row['signals'] and not re.search(gen30.PAT,s) and not re.search(r'하기 위하여 |하였습니다[.]|하였으며 |[을를] 통하여 |하도록 하겠습니다[.]',s):continue
        for e in u.propose(s,genre,False):
            if (e['structure'] or e['rule'].startswith(('spelling_','spacing_'))
                or len(e['replacement'])>=len(e['original'])):continue
            yield part(e['start'],e['end'],e['replacement'],'phrase_'+e['rule'],e['reason'])
        for m in re.finditer(gen30.PAT,s):
            stem,form=m.groups()
            suffix=gen30.decode(form)
            if suffix and suffix==gen30.expected(stem,form):
                yield part(m.start(),m.end(),stem+suffix,'gen30_suffix','명사와 서술어가 이어지는 표현을 간결하게 다듬었어요.')
        # Restrict suffix transfer to the same inflection. In particular,
        # never replace a progressive verb with a simple present predicate.
        for m in re.finditer(r'(?<=[가-힣])(하기 위하여|하였습니다|하였으며|[을를] 통하여)(?=[ ,.])',s):
            form=m[1]
            suffix=gen30.decode(form)
            if suffix and any(suffix==gen30.expected(stem,form) for stem in gen30.NOM.split('|')):
                yield part(m.start(),m.end(),suffix,'gen30_ending','시제와 문장 연결을 유지하고 긴 어미를 줄였어요.')
        if not extended and not set(row['signals']).intersection({'abstract','phrase','opening','ending','주어 반복'}):continue
        for m in re.finditer(r'(?<!\S)([가-힣]{2,8})하기 위해서(?= )',s):
            if gen30.decode('하기 위하여')=='하기 위해':
                yield part(m.start(),m.end(),m[1]+'하기 위해','gen30_purpose','행동의 목적을 나타내는 표현을 줄였어요.')
        if genre in ('resume','general'):
            for m in re.finditer(r'(?<!\S)([가-힣]{2,6}해|만들어|이끌어|키워|쌓아) 나(가고|가며|갈|가는|가겠습니다)(?=[ .])',s):
                if re.search(r'(?:가치|환경|기반|관계|역량|경험|문화|신뢰|사회|미래|성과|목표|능력)[을를] $',s[:m.start()]):
                    yield part(m.start(),m.end(),m[1]+' '+m[2],'auxiliary_progress','이어지는 행동을 나타내는 보조 용언을 짧게 썼어요.')
        # The transformer licenses N의 N -> N N. Restrict it to common
        # process nouns, excluding possessors, proper names and participants.
        for m in re.finditer(r'(?<!\S)([가-힣]{0,6}(?:기술|산업|경제|시장|환경|문화|제도|인공지능|서비스|분야|조직|사회))의 (성장|발전|변화|혁신|확산|개선|활성화|구조|규모|효율|동향|현황)(?=[이가은는을를에도])',s):
            if compact_modifier():
                yield part(m.start(),m.end(),m[1]+' '+m[2],'transformer15_process','이어지는 명사 사이의 조사를 덜어냈어요.')
        if genre=='general':
            m=re.search(r'(?<=[가-힣] )것입니다(?=\.$)',s)
            if m and re.search(r'(?:[가-힣]+할|[가-힣]+될|있을|될|할|갈|나올|바뀔) $',s[:m.start()]):
                yield part(m.start(),m.end(),'겁니다','modal_contraction','예상이나 가능성을 나타내는 어미를 짧게 썼어요.')
        # In parallel action descriptions reuse decoder47's conjunction.
        # Avoid time, condition and purpose clauses where simultaneity matters.
        if (genre in ('resume','general') and 'abstract' in row['signals']
            and '하고' in paragraph_tokens('병렬작업',0) and not re.search(r'동시|동안|함께|때|면서|기 위해|통해|따라',s)):
            for m in re.finditer(r'(?<=[가-힣])하며 (?=[가-힣]{2,8}하는 (?:사람|인재|직원|[가-힣]+자|전문가)[이가은는] )',s):
                yield part(m.start(),m.end(),'하고 ','decoder47_parallel_action','나란히 제시한 두 행동의 연결 어미를 다듬었어요.')
        for m in re.finditer(r'(?<!\S)([가-힣]{2,8})하여(?= )',s):
            if any(a.endswith('하여 ') and b==a[:-3]+'해 ' for _,a,b in engine.lex):
                yield part(m.start(),m.end(),m[1]+'해','connective_contraction','연결 어미를 줄여 다음 동작과 자연스럽게 이었어요.')

def paragraph_options(source,units,genre,expand,extended=False):
    from clre import paragraph18,structure47,document_context as dc,style_core,discourse,link34
    def patch(first,last,a,b,value,rule,reason):
        return dict(n=first['n'],last=last['n'],start=a,end=b,original=source[a:b],
                    replacement=value,rule=rule,reason=reason,edit_type='style')
    yield from style_options(units,genre,patch,extended)
    if len(units)<2 and not extended:return
    if expand:
        yield from layout_options(units,genre,patch)
        yield from clause_options(source,units,genre,patch)
        yield from phrase_options(units,genre,patch,extended)
        yield from discourse_options(source,units,genre,patch)
        yield from prose_options(source,units,genre,patch)
    if len(units)<2:return
    # Pair proposals must come from adjacent units in the same paragraph.
    # In particular, never infer a missing subject or deduplicate events.
    parsed,_=discourse.analyze(source)
    for a,b,plan in link34.plans(source,[]):
        match=[unit for unit in units if a<=unit['start']<unit['end']<=b]
        if len(match)==2 and b-a<=180 and source[a:b]==plan['source']:
            yield patch(*match,a,b,plan['target'],'link34',plan['kind'])
    for left,right in zip(units,units[1:]):
        if source[left['end']:right['start']]!=' ':continue
        a,b=left['start'],right['end']
        if b-a>180:continue
        pair=paragraph18.propose(left['text'],right['text'])
        if pair and pair[1]=='연결어 반복' and left['text']!=right['text']:
            # Keep the two sentences and remove only the repeated cue
            # licensed by paragraph18. The surrounding pair is the evidence.
            cue=right['text'].split(' ',1)[0]+' '
            if (left['text'].startswith(cue) and right['text'].startswith(cue)
                and pair[0]==left['text']+' '+right['text'][len(cue):]):
                # Include the next word so both directions have a real
                # source interval, including the inverse insertion.
                pos=right['start']
                word=right['text'][len(cue):].split(' ',1)[0]
                yield patch(right,right,pos,pos+len(cue+word),word,'paragraph18_cue',pair[2])
        elif pair and pair[1] in ('행동 연결','목적어 병합'):
            yield patch(left,right,a,b,pair[0],'paragraph18',pair[2])
        if len(parsed)==len(units):
            link=dc.linked_candidate(source,parsed[left['id']],parsed[right['id']])
            if link:
                yield patch(right,right,right['start'],b,link['candidate'],link['rule'],
                            '앞 문장에서 밝힌 계획에 맞춰 다음 행동을 연결했어요.')
        if not re.search(engine.guard,source[a:b]):
            for tag,_,target in structure47.candidates(source[a:b],True):
                yield patch(left,right,a,b,target,'decoder47_pair','같은 주어가 반복되는 두 행동을 연결했어요.')
    for i,row in enumerate(units):
        s=row['text']
        if (len(s)>180 or not re.fullmatch(r'[가-힣 ,]+\.',s) or re.search(engine.guard,s)
            or style_core.SCOPE.search(s)):continue
        pos=row['start']
        # Ask R56 for complete structural alternatives when a sentence is
        # long or the same start/end is repeated in adjacent sentences.
        around=' '.join(x['text'] for x in units[max(0,i-1):i+2])
        if engine.review.penalty(engine.review.rhythm(around)):
            for tag,_,target in structure47.candidates(s,False):
                revised=around.replace(s,target,1)
                if engine.review.penalty(engine.review.rhythm(revised))<engine.review.penalty(engine.review.rhythm(around)):
                    yield patch(row,row,pos,row['end'],target,'decoder47_structure',tag)
        if genre!='resume':continue
        def piece(m,value,rule,reason):
            return patch(row,row,pos+m.start(),pos+m.end(),value,rule,reason)
        # The previous sentence must bind the very same group noun. A
        # person, place or first mention cannot be compressed this way.
        if i:
            for m in re.finditer(r'(?<!\S)([가-힣]{2,6})의 ([가-힣]+)([에을를])(?= )',s):
                if (m[1]+'의' not in units[i-1]['text'].split()
                    or m[1] not in ('회사','조직','부서','위원회','센터')
                    or m[1] not in engine.review.patterns['주체']
                    or not re.fullmatch(engine.review.patterns['성과'],m[2])):continue
                if compact_modifier():
                    yield piece(m,m[1]+' '+m[2]+m[3],'transformer15_modifier',
                                '앞 문장에 나온 조직을 다시 언급할 때 반복되는 조사를 줄였어요.')
        # Use the decoder's career linkage for an introductory parallel
        # clause only when a neighbouring sentence repeats the same linkage.
        if i==0 and s.startswith('저는 ') and s.endswith('입니다.') and s.count(', ')==1:
            m=re.search(r'(?<=[가-힣])하고, (?=(?:[가-힣]+의 )?[가-힣]+[을를] )',s)
            if m and '하고, ' in units[1]['text']:
                endings=[v[-2:] for v in paragraph_tokens('경력성과',1) if v.endswith('하며')]
                if len(endings)==1:
                    yield piece(m,endings[0]+' ','decoder47_intro','도입과 다음 문장의 반복되는 연결 어미를 다듬었어요.')
        # For successive commitments keep the discourse marker, subjects,
        # objects and verbs. Vary the placement of an existing frequency.
        if i and units[i-1]['text'].endswith('겠습니다.') and s.endswith('겠습니다.'):
            # A frequency adverb is only eligible in the R56 frequency slot.
            pattern=structure47.forms47['우선가치'][0]
            if '#2' in paragraph_tokens('우선가치',1):
                for word in re.findall(r'[가-힣]+히',pattern):
                    adj=word[:-1]+'한'
                    m=re.search(r'(?<!\S)'+adj+r' ([가-힣]{2,10}[을를] 통해 [가-힣]{2,10}[을를]) (?=[가-힣]+고, )',s)
                    if m:
                        yield piece(m,m[1]+' '+word+' ','decoder47_frequency','빈도를 나타내는 말을 행동 가까이에 두었어요.')

def actor_risk(left,right):
    # A new connective can assign a narrator's next action to a named
    # subject in the previous sentence. Keep the sentence break if unsure.
    from clre import korean_nlp as ko
    if re.match(r'(?:저는|나는|제가|내가|우리는|저희는) ',right):return False
    words=left.split()
    for i,word in enumerate(words[:-1]):
        if word in ('저는','나는','제가','내가','우리는','저희는'):continue
        if word.endswith(('에는','에서는','으로는','에게는','부터는','로는','까지는')):continue
        particle=ko._particle(word)
        if not particle or particle[-1] not in ('subject','topic'):continue
        # Relative clauses modifying an object do not identify the actor.
        if i+2<len(words) and words[i+1].endswith('는') and words[i+2].endswith(('을','를')):continue
        return True
    return False

def participant_change(left,right):
    # Non-narrative prose frequently topicalizes objects. Unlike the
    # narrative test above, distinguish them from explicit participants.
    from clre import sem10
    role=dict(sem10.PATTERNS)['행위 주체']
    def actors(s):
        # An embedded subject of an adnominal clause does not control
        # the final verb. Ignore it for actor detection only.
        s=re.sub(r'(?<!\S)[가-힣]+[이가] (?:[가-힣]+ ){0,2}[가-힣]+는 [가-힣]+(?:을|를|도) ','',s)
        s=re.sub(r'^(?:[가-힣]+[이가] )(?:[가-힣]+ ){1,4}[가-힣]+는지 (?:확인|조사|파악)하려고 ','',s)
        named=re.findall(role,s)
        explicit=re.findall(r'(?<!\S)(저|나|우리|저희|그|그녀|[가-힣]*(?:연구진|팀|주인|대표|동료|친구|분|분들|들|씨|장님|고객|업체|기업|공방|회사|상점))[은는이가] ',s)
        # Unrecognized proper names also act as subjects. A leading
        # bare topic followed by a transitive predicate can be a company
        # or a person. Abstain even when the actor dictionary is silent.
        head=re.match(r'([가-힣A-Za-z]{2,16})(?:은|는|이|가) ',s)
        if (head and re.search(r'[을를] ',s) and not head[1].endswith(('에','에서','부터','로','까지','에게'))
            and not re.match(r'(?:작은|같은|많은|남은|지난|새로운|바뀐|가는|오는) ',s)):
            explicit.append(head[1])
        return named+explicit
    a,b=actors(left),actors(right)
    return bool(a and a!=b)


def paragraph_plan(original,required,genre,edits,locked,signals=None,vetoes=(),extended=False):
    from clre import document_editor as de,document_context as dc,unified_editorial as u,flow17,sem10
    from itertools import product
    # Treat verified basic edits as fixed. Generate and evaluate the
    # paragraph layer on their output, then project its disjoint spans
    # back onto the source. A rewrite must never undo an earlier fix.
    text,mapping=de.compose(original,edits)
    if len(text)>1000:return None
    protected,unbalanced=de.protected_spans(text)
    if unbalanced:return None
    lines=list(re.finditer(engine.line,text))
    # A verified split may create two preview sentences for one audit row.
    # Keep preview numbering for neighbour lookups, but carry source row IDs
    # for locks and for the final edit list sent to the member editor.
    def project(offset):
        return offset+sum(m['preview_end']-m['preview_start']-(m['end']-m['start'])
                          for m in mapping if m['end']<=offset)
    bounds=[(project(m.start()),project(m.end())) for m in re.finditer(engine.line,original)]
    owners={}
    for i,line in enumerate(lines,1):
        matches=[n for n,(a,b) in enumerate(bounds,1) if a<=line.start()<line.end()<=b]
        if len(matches)==1:owners[i]=matches[0]
    def restore(e):
        delta=sum(len(m['original'])-len(m['replacement']) for m in mapping
                  if m['preview_end']<=e['start'])
        return dict(e,start=e['start']+delta,end=e['end']+delta,
                    n=owners[e['n']],last=owners[e['last']])
    paragraphs=[]
    # Keep exact line separators (including CRLF) and leading whitespace.
    for block in re.finditer(r'[^\r\n]+',text):
        a,b=block.span()
        if not block[0].strip():continue
        local=[(e['preview_start']-a,e['preview_end']-a) for e in mapping
               if e['preview_start']<b and e['preview_end']>a]
        units=de.units(block[0],[])
        address={(line.start()-a,line.end()-a):n for n,line in enumerate(lines,1) if a<=line.start()<line.end()<=b}
        for unit in units:
            unit['n']=address.get((unit['start'],unit['end']))
            owner=owners.get(unit['n'])
            unit['signals']=signals[owner-1] if signals and owner else []
        blocked=(not units or any(x['n'] not in owners for x in units)
            or any(lo<b and hi>a for lo,hi in protected)
            or any(term in block[0] for term in required))
        paragraphs.append((block,local,[] if blocked else units))
    if not any(units for _,_,units in paragraphs):return None
    if extended and not edits:
        # Raw decoder volume by itself is not evidence of a style issue.
        # Check only editable rows. An unchanged quote cannot trigger a
        # revision to an unrelated paragraph.
        eligible=[r for _,_,units in paragraphs for r in units if owners[r['n']] not in locked]
        repeated=sum('ending' in r['signals'] for r in eligible)>=3
        timed=sum(bool(re.search(schedule,r['text'])) for r in eligible)>=2
        if not (repeated or timed or any(set(r['signals']).intersection(
                {'abstract','opening','phrase','주어 반복','긴 연결절','장문'}) for r in eligible)):return None
    def boundary(s,e):
        # sem10 counts terminal 했습니다/었습니다 but not the same past
        # morpheme in coordination. License only an exact, invertible ending
        # change, with a second past predicate in the generator's source.
        a,b=e['start'],e['end']
        if s[a:b]!=e['original']:return False
        if e['rule']=='clause_steps':
            m=re.fullmatch(r'([가-힣])고 (잠시|곧|바로|이어서) ',e['original'])
            return bool(m and past_step(m[1]) and e['replacement']==past_step(m[1])+m[2]+' ')
        if a<=0 or s[a-1] not in '했었았':return False
        before,after=e['original'],e['replacement']
        if e['rule']=='flow_break':before,after=after,before
        elif e['rule']=='clause_event':
            m=re.fullmatch(r'습니다\. ([가-힣0-9]+)',before)
            return bool(m and after in (clause_separator()+m[1],'으며, '+m[1],'으며 '+m[1],'고 '+m[1]))
        elif e['rule']!='flow_pair':return False
        m=re.fullmatch(r'습니다\. ([가-힣0-9]+)',before)
        return bool(m and after==(clause_separator() if e['rule']=='flow_pair' else '고 ')+m[1])
    def agreed(verdicts,inflection):
        # A terminal-to-connective conversion can confuse sem10's finite
        # tense counter. All other networks must agree in both directions.
        return all(all(label=='equivalent' or (inflection and name=='sem10')
                       for name,label in vote.items()) for vote in verdicts)
    def tense_only(s,t):
        for x,y in ((s,t),(t,s)):
            if set(sem10.reasons(x,y))!={'시제'}:return False
            if engine.review.delta(x,y) or re.findall(engine.facts,x)!=re.findall(engine.facts,y):return False
            if re.findall(engine.old.prev.FACT,x)!=re.findall(engine.old.prev.FACT,y):return False
        return True
    # A definition can swap two noun phrases without changing its referent.
    # Only accept a counted set with a parallel description. In particular,
    # "A is B" in general is not reversible.
    def exact_definition(e):
        from clre import korean_nlp as ko
        m=re.fullmatch(r'((?:조사|연구|분석|관찰|측정|평가) 대상)은 (.{2,18}[와과] .{1,14}[이가] (?:비슷|유사|동일)한 (?:한|두|세|네|다섯|여섯|[0-9]+) (?:지역|구간|집단|항목|기관|곳|명|건|개))이다',e['original'])
        return bool(m and e['replacement']==m[2]+('이' if ko._coda(m[2]) else '가')+' '+m[1]+'이다')

    def composite(s,t,parts):
        # Review-only second pass for independent paragraphs. Require a
        # commuting pair of revisions: both orders must reproduce the same
        # text and pass both directions at each step. Never split overlapping
        # claims, re-interpret numbers, or normalize away a negation.
        frames=[e for e in parts if e['rule'] in ('clause_topic','clause_subject')]
        if len(frames)!=1 or '\n' not in s or len(t)>1000:return False
        frame=frames[0]
        topic=frame['rule']=='clause_topic'
        if topic:
            if topic_frame(frame['original'])!=frame['replacement']:return False
        elif not exact_definition(frame):return False
        rest=[e for e in parts if e!=frame]
        if not rest or any(e['rule'] not in ('flow_pair','clause_report','clause_event','layout_purpose') for e in rest):return False
        if len({s.count('\n',0,e['start']) for e in parts})!=len(parts):return False
        if any(s[e['start']:e['end']]!=e['original'] or '\n' in e['original']+e['replacement'] for e in parts):return False
        if re.search(r'(?m)^\s*(?:그러나|다만|반면|따라서|이로 인해|앞서|전술한|위의|이에 따라|그 결과)',s):return False
        if not protect(s,t) or not engine.stable54(s,t) or not dc.context_audit(s,t)['passed']:return False
        if engine.review.delta(s,t)!=(['대상'] if topic else []):return False
        if not surface_evidence(s,t,parts,required):return False
        a=de.compose(s,frames)[0]
        b=de.compose(s,rest)[0]
        if not safe(s,a,frames) or not safe(s,b,rest):return False
        def replay(mid,prior,remaining):
            shifted=[]
            for e in remaining:
                d=sum(len(x['replacement'])-len(x['original']) for x in prior if x['end']<=e['start'])
                x=dict(e,start=e['start']+d,end=e['end']+d)
                if mid[x['start']:x['end']]!=x['original']:return False
                shifted.append(x)
            return (de.compose(mid,shifted)[0]==t and protect(mid,t) and engine.stable54(mid,t)
                    and surface_evidence(mid,t,shifted,required) and dc.context_audit(mid,t)['passed'])
        if not replay(a,frames,rest) or not replay(b,rest,frames):return False
        tense=any(boundary(s,e) for e in rest)
        allowed={'인과·조건 순서'} if any(e['rule']=='layout_purpose' for e in rest) else set()
        for x,y,u0,v0 in ((s,t,s,b),(t,s,b,s)):
            if set(sem10.reasons(x,y))!=set(sem10.reasons(u0,v0)):return False
            if set(sem10.reasons(x,y))-allowed-({'시제'} if tense else set()):return False
        if any(set(sem10.reasons(x,y))-allowed for x,y in ((b,t),(t,b))):return False
        checks=meaning([(s,t),(t,s),(a,t),(t,a),(b,t),(t,b),(s,a),(a,s),(s,b),(b,s)])
        # The original full-document disagreement is retained in the UI.
        # For the definition, no step may have even one non-equivalent vote.
        votes=checks['labels']
        if not all(set(v)=={'sem10','pair33'} for v in votes):return False
        if topic and not agreed(votes[:2],tense):return False
        if not topic and any(sem10.reasons(x,y) for x,y in ((a,t),(t,a))):return False
        return (agreed(votes[2:4]+votes[8:],tense) and agreed(votes[4:8],False))
    def safe(s,t,parts):
        # Verify exact comma additions separately from the lexical changes
        # when they are in different paragraphs. Recheck the full text too.
        pauses=[e for e in parts if e['rule']=='decoder42_pause' and
                e['original']=='고 ' and e['replacement']=='고, ']
        if pauses and len(pauses)<len(parts) and '\n' in s:
            core=[e for e in parts if e not in pauses]
            if all('\n' in s[min(a['end'],b['end']):max(a['start'],b['start'])]
                   for a in core for b in pauses):
                return (safe(s,de.compose(s,core)[0],core) and safe(s,de.compose(s,pauses)[0],pauses)
                    and (not sem10.reasons(s,t) or (any(boundary(s,e) for e in core) and tense_only(s,t)))
                    and not (set(sem10.reasons(t,s))-set(sem10.reasons(s,t)))
                    and protect(s,t) and engine.stable54(s,t) and not engine.review.delta(s,t)
                    and surface_evidence(s,t,parts,required) and dc.context_audit(s,t)['passed'])
        # sem10 scans the entire document for 해서 (including 위해서였습니다)
        # and 되어, even when they occur in a different paragraph. Certify
        # the exact decoded transformation, never a general word permutation.
        goals=[e for e in parts if e['rule']=='layout_purpose']
        marker=r'되어|해서|때문|와서|으로 인해|되면|하면'
        misplaced=not goals and '\n' in s and '인과·조건 순서' in sem10.reasons(s,t)
        topics=[e for e in parts if e['rule']=='clause_topic']
        if topics:
            # review45 recognizes overt 을/를 objects only. Verify the
            # exact topic mapping, including particles, and check all
            # remaining edits independently. Score the actual text both ways.
            if any(topic_frame(e['original'])!=e['replacement'] for e in topics):return False
            if engine.review.delta(s,t)==['대상'] and not goals and not any(boundary(s,e) for e in parts):
                rest=[e for e in parts if e not in topics]
                return (len(t)<=1000 and protect(s,t) and engine.stable54(s,t)
                    and (not rest or safe(s,de.compose(s,rest)[0],rest))
                    and all(not sem10.reasons(a,b) and engine.old.prev.compare(a,b)['model']=='equivalent'
                            for a,b in ((s,t),(t,s))) and surface_evidence(s,t,parts,required)
                    and dc.context_audit(s,t)['passed'])
        # Two independent boundary edits can trigger both the literal tense
        # counter and the cause marker. Verify each full block in isolation
        # and require identical separators and the global document trace.
        if goals and any(boundary(s,e) for e in parts) and '\n' in s:
            if topics or len(t)>1000 or not protect(s,t) or engine.review.delta(s,t):return False
            if re.findall(r'[\r\n]+',s)!=re.findall(r'[\r\n]+',t):return False
            if any(set(sem10.reasons(a,b))-{'시제','인과·조건 순서'} for a,b in ((s,t),(t,s))):return False
            blocks=list(re.finditer(r'[^\r\n]+',s))
            targets=re.findall(r'[^\r\n]+',t)
            if len(blocks)!=len(targets):return False
            for block,target in zip(blocks,targets):
                group=[dict(e,start=e['start']-block.start(),end=e['end']-block.start())
                       for e in parts if block.start()<=e['start']<e['end']<=block.end()]
                if any(e['rule']=='layout_purpose' for e in group) and any(boundary(block[0],e) for e in group):return False
                if de.compose(block[0],group)[0]!=target or (group and not safe(block[0],target,group)):return False
            return (engine.stable54(s,t) and surface_evidence(s,t,parts,required) and dc.context_audit(s,t)['passed'])
        if goals or misplaced:
            if misplaced:
                if not any(e['rule']=='layout_anchor' for e in parts):return False
                # A marker elsewhere cannot constrain an independent block.
                for a,b in zip(s.splitlines(),t.splitlines()):
                    if a!=b and (re.search(marker,a+b) or sem10.reasons(a,b) or sem10.reasons(b,a)):return False
            for e in goals:
                src=s[e['start']:e['end']]
                if (src!=e['original'] or not purpose_order() or src.count('기 위해 ')!=1
                    or re.search(marker,src) or re.search(r'지만|므로|거나|이면|고 |면서 |따라 |부터 |이후 |이전 |려고 |라고 |다는 ',src)):return False
                purpose,action=src.split('기 위해 ')
                if e['replacement']!=action+' '+purpose+purpose_order():return False
            others=[e for e in parts if e not in goals and not (misplaced and e['rule']=='layout_anchor')]
            if others and not safe(s,de.compose(s,others)[0],others):return False
            for a,b in ((s,t),(t,s)):
                result=engine.old.prev.compare(a,b)
                if result['flags']!=['인과·조건 순서'] or result['model']!='equivalent':return False
            return (len(t)<=1000 and protect(s,t) and engine.stable54(s,t) and not engine.review.delta(s,t)
                and surface_evidence(s,t,parts,[k for k in required if k in s]) and dc.context_audit(s,t)['passed'])
        edges=[e for e in parts if boundary(s,e)]
        if edges:
            other=[e for e in parts if e not in edges]
            if other and not safe(s,de.compose(s,other)[0],other):return False
            if not tense_only(s,t):return False
        # The discourse trace may lose only duplicate additive cues
        # independently proposed by paragraph18. Check all other markers.
        cues=[e for e in parts if e['rule']=='paragraph18_cue']
        context=de.compose(s,cues)[0] if cues else s
        return (t!=s and len(t)<=1000 and engine.stable54(s,t)
            and (bool(edges) or (not sem10.reasons(s,t) and not sem10.reasons(t,s)))
            and surface_evidence(s,t,parts,[k for k in required if k in s])
            and dc.context_audit(context,t)['passed']
            and (bool(edges) or (engine.verify(s,t)['state']=='pass' and engine.verify(t,s)['state']=='pass')))
    def penalty(s):
        # Openings and endings repeat only within the same paragraph.
        return sum(engine.review.penalty(engine.review.rhythm(line))
                   for line in s.splitlines() if line.strip())
    def protect(s,t):
        return re.findall(engine.facts,s)==re.findall(engine.facts,t) and all(s.count(k)==t.count(k) for k in required)
    remaining=max(0,5-len(edits))
    def gain(parts):
        if not extended:return 0
        return min(remaining,sum(e['rule']!='decoder42_pause' for e in parts))
    reviewed=0
    pools=[]
    for block,local,units in paragraphs:
        p=block[0]
        def absolute(parts):
            return [dict(e,start=e['start']+block.start(),end=e['end']+block.start()) for e in parts]
        if not units:
            pools.append([(0,[])])
            continue
        candidates=[]
        seen=set()
        # A style signal is an independent reason to run the decoders.
        # Spelling errors and paragraph breaks are not prerequisites.
        expand=extended or bool(edits) and len(paragraphs)>1 or any(
            set(row['signals']).intersection({'abstract','phrase','opening','주어 반복','장문','긴 연결절'})
            for row in units)
        for e in paragraph_options(p,units,genre,expand,extended):
            if reviewed>=32:break
            if e['n']!=e['last']:
                left=next(x['text'] for x in units if x['n']==e['n'])
                right=next(x['text'] for x in units if x['n']==e['last'])
                if (left.startswith(('저는 ','나는 ','우리는 ','저희는 ')) and
                    right.startswith(left.split()[0]+' ') and right.split()[0] in e['replacement'].split()):continue
                if genre=='general' and actor_risk(left,right):continue
                if (genre!='general' and e['rule'] not in ('decoder47_nominal','decoder47_coord')
                    and participant_change(left,right)):continue
            if any(owners[q] in locked for q in range(e['n'],e['last']+1)):continue
            if any(a<e['end'] and b>e['start'] for a,b in local):continue
            if vetoes:
                lo=next(x['start'] for x in units if x['n']==e['n'])
                hi=next(x['end'] for x in units if x['n']==e['last'])
                if [owners[e['n']],owners[e['last']],p[lo:e['start']]+e['replacement']+p[e['end']:hi]] in vetoes:continue
            key=(e['start'],e['end'],e['replacement'])
            if key in seen:continue
            seen.add(key)
            reviewed+=1
            first=e['n']-1 if e['rule']=='paragraph18_cue' else e['n']
            lo=next(x['start'] for x in units if x['n']==first)
            # A repeated connective can only be assessed with its neighbour.
            # The actual edit stays anchored to a single sentence.
            last=e['last']+1 if e['rule']=='decoder47_intro' else e['last']
            hi=next(x['end'] for x in units if x['n']==last)
            if e['rule'].startswith('layout_') or e['rule'] in ('decoder47_place','clause_subject','clause_topic','clause_steps','clause_work'):
                # Evaluate the topic or purpose with its previous and next
                # sentence. Bound the context to the five-model input size.
                for item in units:
                    if item['n']==first-1 and hi-item['start']<=180:lo=item['start']
                    if e['rule']!='clause_steps' and item['n']==last+1 and item['end']-lo<=180:hi=item['end']
                # Ground a first-person sequence in its preceding speaker
                # turn. Keep the following sentence (possibly a new actor)
                # outside this context.
                if e['rule']=='clause_steps' and re.match(r'(나는|저는|제가|내가) ',p[lo:]):
                    for item in units:
                        if item['n']==first-2 and hi-item['start']<=180:lo=item['start']
            s=p[lo:hi]
            t=p[lo:e['start']]+e['replacement']+p[e['end']:hi]
            if max(len(s),len(t))>180 or not safe(s,t,[dict(e,start=e['start']-lo,end=e['end']-lo)]):continue
            candidates.append((e,s,t))
        if not candidates:
            pools.append([(0,[])])
            continue
        pairs=[pair for _,s,t in candidates for pair in [(s,t),(t,s),(s,s)]]
        labels=meaning(pairs)['labels']
        scores=score_pairs(pairs,genre)['scores']
        approved=[]
        for i,(e,s,t) in enumerate(candidates):
            offset=3*i
            vals=labels[offset:offset+2]
            if any(len(v)!=5 for v in vals):continue
            if not agreed(vals, boundary(p,e)):continue
            f,r,base=scores[offset:offset+3]
            if min(f['r54'],f['r55'],r['r54'],r['r55'])<.8:continue
            if not all(v>base['preference'][k] for k,v in f['preference'].items()):continue
            approved.append(e)
        if not approved:
            pools.append([(0,[])])
            continue
        # Search over source-bound combinations, not replacements of a
        # previously generated string. Score rhythm and flow on the whole.
        choices=[(0,[])]
        ranker=u.load_ranker()
        old_notes=flow17.flow(p,genre)['notes']
        for e in approved:
            variants=[]
            for _,parts in choices:
                if any((v['n']!=v['last'] or e['n']!=e['last']) and
                       v['n']<=e['last'] and v['last']>=e['n'] for v in parts):continue
                if any(v['start']<e['end'] and v['end']>e['start'] for v in parts):continue
                trial=sorted(parts+[e],key=lambda x:x['start'])
                t,_=u.compose(p,trial)
                if not safe(p,t,trial) or penalty(t)>penalty(p):continue
                if set(flow17.flow(t,genre)['notes'])-set(old_notes):continue
                # R54/55 score the affected sentence or pair above, as in
                # rank55. Do not feed unrelated sentences into that classifier.
                # Score combinations again when several edits interact.
                if len(trial)>1 and min(engine.predict54(p,t,engine.weights54),engine.predict55(p,t,engine.weights55))<.8:continue
                # Prefer a verified change to structure over punctuation alone.
                # Favor a coherent span over isolated punctuation, and avoid
                # consecutive sentences with the same newly added connector.
                reach=len({n for v in trial for n in range(v['n'],v['last']+1)})
                links=[v for v in trial if v['n']!=v['last']]
                repeated=sum(v['last']+1==w['n'] and v['replacement'][:2]==w['replacement'][:2]
                             for v,w in zip(links,links[1:]))
                merit=penalty(p)-penalty(t)+reach-3*repeated+sum(
                    -.5 if v['rule']=='decoder42_pause' else 1 for v in trial)
                register=register_score(units,genre,trial)
                if register<=-5:continue
                variants.append((merit+ranker.score(p,t,genre)+register,trial))
            # Keep the unchanged choice available even in a crowded pool.
            choices=[(0,[])]+sorted(choices[1:]+variants,key=lambda v:(-gain(v[1]),-v[0]))[:7]
        # The three short-input semantic networks are limited to 180
        # characters. Longer paragraphs use the two full-length networks
        # here, after all five have checked each new sentence-level edit.
        pairs=[]
        for _,parts in choices:
            t,_=u.compose(p,parts)
            pairs.extend([(p,t),(t,p)])
        verdicts=meaning(pairs)['labels']
        pools.append([(score,absolute(parts)) for i,(score,parts) in enumerate(choices)
            if not parts or agreed(verdicts[2*i:2*i+2],any(boundary(p,e) for e in parts))])
    if not any(parts for pool in pools for _,parts in pool):return None
    # Keep the document search bounded. A reader can restore any paragraph
    # independently, so all combinations of the visible decisions must pass.
    beam=[(0,[])]
    for pool in pools:
        expanded=[(v+w,p+[q]) for v,p in beam for w,q in pool]
        def priority(item):
            score,blocks=item
            return (-gain(e for group in blocks for e in group),
                    -sum(any(map(structural,group)) for group in blocks),-score)
        beam=sorted(expanded,key=priority)[:80]
    visited={}
    # A local pass is necessary, but *every* reachable paragraph subset
    # must also agree with its own fixed spelling/spacing baseline. Batch
    # the full-length networks once and share identical subset results.
    comparisons={}
    review_only=set()
    def check(parts):
        fixed=[e for e in parts if 'id' in e]
        result,_=u.compose(original,parts)
        if result in visited:return visited[result]
        baseline,_=u.compose(original,fixed)
        if fixed and editor_preview(original,required,fixed)['text']!=baseline:return False
        layer=[]
        for e in parts:
            if 'id' in e:continue
            delta=sum(len(f['replacement'])-len(f['original']) for f in fixed if f['end']<=e['start'])
            layer.append(dict(e,start=e['start']+delta,end=e['end']+delta))
        visited[result]=(protect(original,result) and (not layer or
            (safe(baseline,result,layer) and penalty(result)<=penalty(baseline))))
        if (not visited[result] and len(layer)>1 and protect(original,result)
            and penalty(result)<=penalty(baseline) and composite(baseline,result,layer)):
            review_only.add(result)
            visited[result]=True
        if visited[result] and layer:comparisons[result]=baseline
        return visited[result]
    ranges=[m.span() for m in re.finditer(r'[^\r\n]+',original) if m[0].strip()]
    plans=[]
    dependencies={}
    seen_previews=set()
    for _,parts in beam:
        if not any(parts):continue
        extra=[restore(e) for group in parts for e in group]
        if any(original[e['start']:e['end']]!=e['original'] for e in extra):continue
        final=sorted(edits+extra,key=lambda e:e['start'])
        groups=[[e for e in final if a<=e['start']<e['end']<=b] for a,b in ranges]
        groups=[q for q in groups if q]
        if not groups or len(groups)>5:continue
        if sum(map(len,groups))!=len(final):continue
        if not check(final):continue
        subsets=[[e for part in subset for e in part]
                 for subset in product(*[(group,[]) for group in groups]) if any(subset)]
        if not all(map(check,subsets)):continue
        preview,_=u.compose(original,final)
        if preview in seen_previews or preview in (original,text):continue
        seen_previews.add(preview)
        plan=dict(inflection_check=any(boundary(text,e) for group in parts for e in group),
                    preview=preview,edits=[dict(e,state='pass') for e in final],paragraphs=len(paragraphs),
                    changed=len(groups),reviewed=reviewed,combinations=2**len(groups))
        dependencies[preview]={u.compose(original,subset)[0] for subset in subsets}
        signature=frozenset((e['start'],e['end'],e['replacement'].replace(',','')) for e in extra)
        if not any(signature==keys for keys,_ in plans):plans.append((signature,plan))
        if len(plans)>=48 or len(groups)>4:break
    if not plans:return None
    pairs=[pair for t,s in comparisons.items() for pair in ((s,t),(t,s))]
    labels=meaning(pairs)['labels']
    for i,result in enumerate(comparisons):
        votes=labels[2*i:2*i+2]
        if len(votes)!=2 or any(not {'sem10','pair33'}<=v.keys() for v in votes) or not agreed(votes,False):
            review_only.add(result)
    for _,plan in plans:
        conflicts=dependencies[plan['preview']] & review_only
        plan['status']='review' if conflicts else 'pass'
        if conflicts:
            plan['composition_check']=True
            plan['review_reason']=('모든 문단을 합친 결과' if plan['preview'] in conflicts else '일부 문단을 합친 결과')+'에서 글 전체의 의미 판정이 일치하지 않았어요.'
    # Rank complete plans only after the document and every toggle combination
    # have been checked. Fixed sentence edits occur exactly once in each plan.
    # Five is a preference, never an acceptance threshold or a reason to join
    # different alternatives. Above it, keep the existing editorial ordering.
    def substantive(plan):
        return [e for e in plan['edits'] if 'id' not in e and e['rule']!='decoder42_pause']
    def coverage(item):
        _,plan=item
        spans=substantive(plan)
        def count(items):
            return len({i for i,(a,b) in enumerate(ranges) if any(a<=e['start']<b for e in items)})
        approved=plan['status']=='pass' and not plan.get('composition_check')
        gain=min(remaining,len(spans)) if approved else 0
        return approved,gain,count(list(filter(structural,spans))),count(spans)
    plans.sort(key=coverage,reverse=True)
    main,primary=plans.pop(0)
    if extended:
        if primary['status']!='pass' or not substantive(primary):return None
        primary['extended_search']=True
    if remaining and primary['status']=='pass' and substantive(primary):
        primary['prefer_for_coverage']=True
    # Prefer new edits to subsets already reachable via paragraph toggles.
    # A secondary plan must preserve any required structural corrections.
    selected=[main]
    def rebuilt(plan):
        return {i for i,(a,b) in enumerate(ranges) if any(a<=e['start']<b and 'id' not in e and structural(e) for e in plan['edits'])}
    covered=rebuilt(primary)
    alternatives=[]
    while plans and len(alternatives)<2:
        def diversity(item):
            keys,option=item
            return (len(rebuilt(option)-covered),len(rebuilt(option)),not option.get('composition_check'),
                    len(keys.difference(*selected)),len(keys&main))
        item=max(plans,key=diversity)
        plans.remove(item)
        keys,plan=item
        if not keys.difference(*selected):continue
        if any(e['rule']=='decoder47_intro' and e not in plan['edits'] for e in primary['edits']):continue
        selected.append(keys)
        covered.update(rebuilt(plan))
        alternatives.append(plan)
    if alternatives:primary['alternatives']=alternatives
    return primary
`;
