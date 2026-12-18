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

def paragraph_options(source,units,genre):
    from clre import paragraph18,structure47,document_context as dc,style_core,discourse,link34
    def patch(first,last,a,b,value,rule,reason):
        return dict(n=first['n'],last=last['n'],start=a,end=b,original=source[a:b],
                    replacement=value,rule=rule,reason=reason,edit_type='style')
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

def paragraph_plan(original,required,genre,edits,locked):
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
    if len(lines)!=len(list(re.finditer(engine.line,original))):return None
    def restore(e):
        delta=sum(len(m['original'])-len(m['replacement']) for m in mapping
                  if m['preview_end']<=e['start'])
        return dict(e,start=e['start']+delta,end=e['end']+delta)
    paragraphs=[]
    # Keep exact line separators (including CRLF) and leading whitespace.
    for block in re.finditer(r'[^\r\n]+',text):
        a,b=block.span()
        if not block[0].strip():continue
        local=[(e['preview_start']-a,e['preview_end']-a) for e in mapping
               if e['preview_start']<b and e['preview_end']>a]
        units=de.units(block[0],[])
        address={(line.start()-a,line.end()-a):n for n,line in enumerate(lines,1) if a<=line.start()<line.end()<=b}
        for unit in units:unit['n']=address.get((unit['start'],unit['end']))
        blocked=(len(units)<2 or any(not x['n'] or x['n'] in locked for x in units)
            or any(lo<b and hi>a for lo,hi in protected)
            or any(term in block[0] for term in required))
        paragraphs.append((block,local,[] if blocked else units))
    if not any(units for _,_,units in paragraphs):return None
    def safe(s,t,parts):
        # The discourse trace may lose only duplicate additive cues
        # independently proposed by paragraph18. Check all other markers.
        cues=[e for e in parts if e['rule']=='paragraph18_cue']
        context=de.compose(s,cues)[0] if cues else s
        return (t!=s and len(t)<=1000 and engine.stable54(s,t)
            and not sem10.reasons(s,t) and not sem10.reasons(t,s)
            and surface_evidence(s,t,parts,[k for k in required if k in s])
            and dc.context_audit(context,t)['passed']
            and engine.verify(s,t)['state']=='pass' and engine.verify(t,s)['state']=='pass')
    def penalty(s):
        return engine.review.penalty(engine.review.rhythm(s))
    def protect(s,t):
        return re.findall(engine.facts,s)==re.findall(engine.facts,t) and all(s.count(k)==t.count(k) for k in required)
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
        for e in paragraph_options(p,units,genre):
            if reviewed>=32:break
            if any(a<e['end'] and b>e['start'] for a,b in local):continue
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
            if any(len(v)!=5 or set(v.values())!={'equivalent'} for v in labels[offset:offset+2]):continue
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
                if any(v['start']<e['end'] and v['end']>e['start'] for v in parts):continue
                trial=sorted(parts+[e],key=lambda x:x['start'])
                t,_=u.compose(p,trial)
                if not safe(p,t,trial) or penalty(t)>penalty(p):continue
                if set(flow17.flow(t,genre)['notes'])-set(old_notes):continue
                # R54/55 score the affected sentence or pair above, as in
                # rank55. Do not feed unrelated sentences into that classifier.
                # Score combinations again when several edits interact.
                if len(trial)>1 and min(engine.predict54(p,t,engine.weights54),engine.predict55(p,t,engine.weights55))<.8:continue
                merit=penalty(p)-penalty(t)+len(trial)+sum(v in approved for v in trial)
                variants.append((merit+ranker.score(p,t,genre),trial))
            choices=sorted(choices+variants,key=lambda v:-v[0])[:8]
        # The three short-input semantic networks are limited to 180
        # characters. Longer paragraphs use the two full-length networks
        # here, after all five have checked each new sentence-level edit.
        pairs=[]
        for _,parts in choices:
            t,_=u.compose(p,parts)
            pairs.extend([(p,t),(t,p)])
        verdicts=meaning(pairs)['labels']
        pools.append([(score,absolute(parts)) for i,(score,parts) in enumerate(choices)
            if not parts or all(set(v.values())=={'equivalent'} for v in verdicts[2*i:2*i+2])])
    if not any(parts for pool in pools for _,parts in pool):return None
    # Keep the document search bounded. A reader can restore any paragraph
    # independently, so all combinations of the visible decisions must pass.
    beam=[(0,[])]
    for pool in pools:
        beam=sorted([(v+w,p+[q]) for v,p in beam for w,q in pool],key=lambda x:-x[0])[:32]
    visited={}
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
        return visited[result]
    ranges=[m.span() for m in re.finditer(r'[^\r\n]+',original) if m[0].strip()]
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
        if not all(check([e for part in subset for e in part])
                   for subset in product(*[(group,[]) for group in groups]) if any(subset)):continue
        preview,_=u.compose(original,final)
        return dict(preview=preview,edits=[dict(e,state='pass') for e in final],paragraphs=len(paragraphs),
                    changed=len(groups),reviewed=reviewed,combinations=2**len(groups))
    return None
`;
