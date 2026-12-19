// Loaded by the in-memory ZIP bridge. Derive the search space from the supplied
// vocabularies and grammar, never from prompts, test fixtures or a user document.
export const proofreadingBridge = String.raw`
SHORT_SURFACE_LIMIT=16

@lru_cache(None)
def surface_vocabulary():
    from clre import flow17,pair19,sem10
    from clre.neural_grammar import decompose
    from collections import defaultdict
    grams = flow17.DATA['weights'].keys() & pair19.MODEL['weights'].keys()
    tense = dict(sem10.PATTERNS)['시제']
    endings = defaultdict(set)
    for word in grams:
        if len(word)!=4 or not re.fullmatch(tense,word):continue
        _,_,final=decompose(word[0])
        # A missing shift on the final consonant ㅆ. Do not substitute stems,
        # intact tense markers, arbitrary neighbouring syllables or synonyms.
        if final==20:
            endings[chr(ord(word[0])-1)+word[1:]].add(word)
    words=set(engine.net56['vocab'])
    contexts=defaultdict(set)
    for _,_,phrase in engine.lex:
        for last,token in re.findall(r'([가-힣]) ([가-힣])(?= |$)',phrase):
            if token in words:
                contexts[last].add(token)
    return tense,endings,contexts

@lru_cache(None)
def gap_forms():
    # The R56 scope grammar knows the joined form only before a space.
    # Infer the allowed boundary from the ZIP's orthographic entries.
    from clre.style_core import scope_trace
    forms={}
    for kind,before,after in engine.lex:
        if kind!='표기' or before.replace(' ','')!=after.replace(' ',''):continue
        token=before.split()[0]
        trace=scope_trace(before)
        if len(trace)==1 and trace[0].replace(' ','')==token and trace[0]!=token:
            forms[token]=trace[0]
    return forms

def vowel_fix(s,a,b):
    from clre.neural_grammar import decompose
    word=s[a:b]
    if len(word)!=1:return None
    _,_,contexts=surface_vocabulary()
    onset,vowel,coda=decompose(word)
    if vowel not in (3,7) or word in engine.net56['vocab']:return None
    # With an isolated syllable require a unique decoder token also
    # attested as a separate word in the R56 lexicon.
    if a==0 and re.fullmatch(r'[.!?]*',s[b:]):
        tokens=set().union(*contexts.values())
    elif a>=2 and s[a-1]==' ' and decompose(s[a-2]):
        previous=s[a-2]
        tokens=contexts.get(previous,())
        if not tokens and len(s)<=SHORT_SURFACE_LIMIT:
            # A different verb may carry the same adnominal final ㄹ.
            tokens={w for key,items in contexts.items() if decompose(key)[2]==decompose(previous)[2]
                    for w in items}
    else:return None
    matches=[w for w in tokens if decompose(w)==(onset,vowel-2,coda)]
    return matches[0] if len(matches)==1 else None

def edge_gap(s):
    if len(s)>SHORT_SURFACE_LIMIT:return None
    for joined,split in gap_forms().items():
        # A one-syllable prefix can be part of a noun. With no following
        # predicate, abstain even if both gap models separate the token.
        match=re.fullmatch(r'(?:[가-힣]{2,})?('+re.escape(joined)+r')[.!?]*',s)
        if match:return match.start(1),match.end(1),split
        if s.startswith(joined) and re.match(' (?:있|없)',s[len(joined):]):
            return 0,len(joined),split
    return None

def short_form(s,patch,a,b):
    # This route certifies an orthographic operation, never a sentence
    # rewrite. The regular fact, marker, span and protection gates still run.
    from clre import style_core
    if len(s)>SHORT_SURFACE_LIMIT:return None
    before,after=s[a:b],patch['replacement']
    rule=patch['rule']
    if rule=='jamo_final' and len(before)>=4 and re.fullmatch(r'[.!?]*',s[b:]):
        _,endings,_=surface_vocabulary()
        if (before[:-4]==after[:-4] and endings.get(before[-4:])=={after[-4:]}
            and any(phrase.rstrip('.').endswith(after[-4:]) for _,_,phrase in engine.lex)):
            return 'ending'
    if rule=='jamo_vowel' and vowel_fix(s,a,b)==after:return 'vowel'
    if rule=='spacing_su':
        grammar=next(r for r in style_core.RULES if r.id==rule)
        match=re.compile(grammar.pattern).match(s,a)
        if match and match.end()==b and match.expand(grammar.replacement)==after:return 'spacing'
    if rule=='spacing_su_edge' and edge_gap(s)==(a,b,after):return 'gap'
    return None

@lru_cache(None)
def pair_endings():
    # The intersection with Flow17 misses less frequent contracted past
    # endings. Require overlapping Pair19 features for the stem AND ending.
    from clre import pair19
    from clre.neural_grammar import decompose
    grams=pair19.MODEL['weights']
    return frozenset(w for w in grams if len(w)==4 and w.endswith('습니다')
                     and decompose(w[0]) and decompose(w[0])[2]==20)

WINDOW_PREFIXES=('boundary_','frame_','spelling_dwaet','spelling_myeochil','pair19_')

def orthographic_windows(s):
    from clre import extended_editor as ext, pair19, flow17, korean_nlp as ko, generative
    from clre.neural_grammar import decompose
    # Keep ExtendedEditor's boundaries and end-of-sentence restrictions.
    paths=ext.orthographic_paths(s)
    for rule,before,_ in ext.RULES:
        if rule not in ('spelling_dwaet','spelling_myeochil'):continue
        for name,target in paths:
            if name!=rule:continue
            a=s.index(before)
            if rule=='spelling_dwaet':
                # The native rule below covers the complete inflected word.
                m=re.search(r'(?<!\S)[가-힣]+$',s[:a])
                if not m:continue
                a=m.start()
                b=len(s)-1
            else:b=a+len(before.rstrip())
            yield a,b,target[a:b],'spelling',rule
    word=re.search(r'(?<!\S)([가-힣]+)(?=[.!?]*$)',s)
    # Inflect the ZIP's contracted past rule for the plain declarative.
    # Decode only the suffix: the small gap decoders often drop the stem.
    if word and len(word[0])>=4:
        for rule,before,after in ext.RULES:
            if rule!='spelling_dwaet' or not before.endswith('습니다.'):continue
            suffix=before[:-4]+'다'
            if word[0].endswith(suffix) and after.endswith('습니다.') and decompose(after[0])[2]==20:
                yield word.end()-len(suffix),word.end(),after[:-4]+'다','spelling',rule
    if word and len(word[0])>=5:
        w=word[0]
        if decompose(w[-4])[2]==19 and w[-4:] not in surface_vocabulary()[1]:
            alt=w[:-4]+chr(ord(w[-4])+1)+w[-3:]
            grams=pair19.MODEL['weights']
            if (alt[-4:] in pair_endings() and alt[-5:-1] in grams and
                w[-4:] not in grams and w[-5:-1] not in grams):
                yield word.start(),word.end(),alt,'spelling','pair19_final'
    # Recover a single missing boundary from R56's own constructions.
    # Match a whole word + predicate, not a suffix inside a noun.
    for entry,_ in engine.short51:
        if ' 수 있' not in entry:continue
        stem,tail=entry.split(' ',1)
        if not stem.endswith('을'):continue
        for m in re.finditer(r'(?<!\S)'+re.escape(stem+tail.rstrip())+r'(?=\s|[.!?]|$)',s):
            yield m.start(),m.end(),entry.rstrip(),'spacing','boundary_modal'
    for m in re.finditer(r'(?<=[가-힣])하는데(?= (필요|소요)(?:한|되는|한지|할|하게|된) )',s):
        split=m[0][:-1]+' '+m[0][-1]
        if split in pair19.MODEL['weights'] and ' '+m[1] in flow17.DATA['weights']:
            yield m.start(),m.end(),split,'spacing','boundary_purpose'
    # For a non-hada predicate require an object followed by a concrete
    # resource complement. A bare -는데 can be a connective; leave it alone.
    for m in re.finditer(r'(?<!\S)([가-힣]+[을를]) ([가-힣]{1,8})(는데) (필요한|소요되는) (비용|시간|기간|예산|경비|인력|자금)(?:은|는|이|가|을|를) ',s):
        if (m[2].endswith(('하','있','없','않','했','었','았','겠')) or
            (ko._particle(m[1]) or [None])[-1]!='object' or
            re.search(r'지만 |그런데 |다만 |반면 |[,.!?]|(?:^| )안 ',s[:m.start(3)])):continue
        split=m[3][0]+' '+m[3][1]
        if split in pair19.MODEL['weights'] and ' '+m[4][:2] in flow17.DATA['weights']:
            yield m.start(3),m.end(3),split,'spacing','boundary_resource'
    # A distributive particle binds to the counter. Do not join arbitrary
    # one-character words, names, quoted units, or the adverb 씩씩하게.
    counters=set(re.findall(r'[가-힣]+',engine.review.patterns['수량']))
    for m in re.finditer(r'(?<!\S)(?:한|두|세|네|다섯|여섯|\d+) ([가-힣]) (씩)(?= |[.!?]|$)',s):
        if m[1] in counters and generative.SCOPE.fullmatch(m[2]):
            yield m.start(1),m.end(),m[1]+m[2],'spacing','boundary_counter'
    # Only a motion clause with an explicit location/direction and a
    # time/location complement. Each component must parse separately.
    for m in re.finditer(r'(?<!\S)([가-힣]+) ([가-힣]{0,6}([가오])는)(길에)(?= |[.!?]|$)',s):
        loc=ko._particle(m[1])
        if (loc and loc[1] in ('으로','로','에서','에') and
            any(stem==m[3] for stem,_ in ko.IRREGULAR.values()) and
            ko._particle(m[4]) and ko._particle(m[4])[2]=='time_or_location'):
            yield m.start(2),m.end(),m[2]+' '+m[4],'spacing','boundary_location'

def predicate_windows(s,genre):
    from clre import unified_editorial as u, korean_nlp as ko, neural_grammar as ng, gen30
    if (u.RISK.search(s) or u.SCOPE.search(s) or re.search(engine.guard,s) or
        not re.fullmatch(r'[가-힣 ]+\.',s)):return
    # Let Gen30 license the light verb. Transfer its intent to the
    # corresponding nominal frame only if the two suffix decodes agree.
    m=re.search(r'(?<!\S)([가-힣]+)([을를]) (실시)(합니다|했습니다|하겠습니다)\.$',s)
    if m and m[1] in ko.STEMS and ng.object_particle(m[1])==m[2]:
        a,b=m.span(3)
        normalized=s[:a]+'진행'+s[b:]
        frame=u.NOMINAL.fullmatch(normalized)
        if frame:
            words=frame['noun'].split()
            while len(words)>1:
                role=ko._particle(words[0])
                if words[0] not in ko.TIME and not (role and role[2]=='time_or_location'):break
                words.pop(0)
            # Leave time, place and possessive modifiers outside the
            # nominal frame. Bind the head only after the last modifier.
            cut=max((i+1 for i,w in enumerate(words[:-1]) if w.endswith(('에서는','에는','의'))),default=0)
            words=words[cut:]
            noun=' '.join(words)
            lo=frame.end('noun')-len(noun)
            if ng.safe_object(noun):
                options=u.propose(normalized[lo:],genre,False)
                for edit in options:
                    if edit['rule']!='nominal_frame':continue
                    if gen30.decode(m[2]+' '+m[3]+m[4])!=m[2]+' '+m[4]:continue
                    if gen30.decode(m[2]+' 진행'+m[4])!=m[2]+' '+m[4]:continue
                    yield lo,len(s)-1,edit['replacement'][:-1],'style','frame_nominal'
    # Inflect only the auxiliary, preserving the complete source stem.
    m=re.search(r'(?<!\S)([가-힣]{2,8})(되)어졌(다|습니다)\.$',s)
    if (m and ko._predicate(m[2]+'었다')==(m[2],'었다') and ng.decompose(s[m.start(3)-1])[2]==20
        and not m[1].endswith('게')):
        yield m.start(2),len(s)-1,m[2]+'었'+m[3],'style','frame_passive'
    # Reduce a bare activity frame only with a direct object, a single
    # unmodified time noun and an inflection known to the bundled parser.
    m=re.search(r'(?<!\S)([가-힣]+[을를]) ([가-힣]+)는 (시간을) 가(졌)습니다\.$',s)
    if (m and m[3] in engine.net56['vocab'] and ko._particle(m[1]) and
        ko._particle(m[1])[2]=='object' and s.count(m[3])==1 and
        not ng.TIME.search(s) and not ng.SCOPE.search(s)):
        stem=m[2]
        past=next((w for w,(root,ending) in ko.IRREGULAR.items() if root==stem and
                   w.endswith('습니다') and ko._modality(w)[0]=='past'),None)
        if not past and ko._coda(stem) and ko.OTHER.fullmatch(stem+'었다'):
            _,vowel,_=ng.decompose(stem[-1])
            past=stem+('았습니다' if vowel in (0,8) else '었습니다')
        # Transfer ㅣ + 었 -> ㅕㅆ from the supplied irregular inflections.
        # Require two witnesses and keep the stem onset and all modifiers.
        if not past and len(stem)>=2 and ng.decompose(stem[-1])[1:]==(20,0):
            forms=[ord(w[-4])-ord(root[-1]) for w,(root,ending) in ko.IRREGULAR.items()
                   if ending=='었+습니다' and ng.decompose(root[-1])[1:]==(20,0)
                   and w.endswith('습니다') and w[:-4]==root[:-1] and ng.decompose(w[-4])[1:]==(6,20)]
            if len(forms)>=2 and len(set(forms))==1 and ng.decompose(m[4])[2]==20:
                target=stem[:-1]+chr(ord(stem[-1])+forms[0])+'습니다'
                yield m.start(2),len(s)-1,target,'style','frame_contracted'
        if past and ko._modality(past)[0]=='past' and ng.decompose(m[4])[2]==20:
            yield m.start(2),len(s)-1,past,'style','frame_activity'

def polarity_question(s,offset):
    # Never change polarity on the user's behalf. Require an overt subject,
    # an adjacent predicate ending and a recognized negative auxiliary.
    from clre import korean_nlp as ko,sem10
    m=re.search(r'(?<!\S)([가-힣]+[이가]) ([가-힣]지|[가-힣]+하지) (안았(?:다|습니다))(?=[.!?]*$)',s)
    if (not m or not ko._particle(m[1]) or ko._particle(m[1])[2]!='subject'
        or re.search(engine.guard,s) or engine.review.frame(s)['대상']):return
    neg=next((v for v in re.findall(r'하지 ([가-힣]+)',ko.HADA.pattern) if v.startswith('않았')),None)
    if not neg:return
    alternative=neg[0]+m[3][1:]
    other=s[:m.start(3)]+alternative+s[m.end(3):]
    # This is a question about author intent, never an approved patch.
    # Return the exact token boundary, not a search-and-replace instruction.
    if sem10.reasons(s,other)==['부정'] and 'facts' in engine.verify(s,other)['reasons']:
        return dict(reason='부정 표현이라면 ‘'+alternative+'’를 선택해 주세요.',
            choice=dict(start=offset+m.start(3),end=offset+m.end(3),
                        original=m[3],replacement=alternative,sentence=s))

def surface_paths(text,spans,editorial,genre):
    from clre import unified_editorial as u
    tense,endings,_=surface_vocabulary()
    protected,_=u.protected_spans(text)
    candidates=[]
    for n,m in enumerate(spans,1):
        s=m[0]
        if any(a<m.end() and m.start()<b for a,b in protected):continue
        if u.PROTECTED.search(s) or re.search(r"[<>/'\\]",s):continue
        def offer(a,b,replacement,kind,rule):
            if len(candidates)>=64:return
            candidates.append(dict(n=n,start=a,end=b,original=text[a:b],
                replacement=replacement,edit_type=kind,rule=rule))
        # Keep the supplied editor's actual minimal spans, even if it also
        # suggests unrelated stylistic edits elsewhere in this sentence.
        for edit in editorial['edits']:
            tag=edit['rule'].partition('_')[0]
            if tag in ('spacing','spelling') and m.start()<=edit['start']<edit['end']<=m.end():
                offer(edit['start'],edit['end'],edit['replacement'],tag,edit['rule'])
        if len(s)<=180:
            for window in (orthographic_windows(s),predicate_windows(s,genre)):
                for a,b,after,kind,rule in window:
                    offer(m.start()+a,m.start()+b,after,kind,rule)
        gap=edge_gap(s)
        if gap:
            a,b,split=gap
            offer(m.start()+a,m.start()+b,split,'spacing','spacing_su_edge')
        for token in re.finditer(r'(?<!\S)[가-힣]+(?=[.!?,]*$|[,.!?]?\s)',s):
            word=token[0]
            if len(word)>=4 and re.fullmatch(r'[.!?]*',s[token.end():]):
                choices=endings.get(word[-4:],())
                if len(choices)==1 and not re.search(tense,word):
                    offer(m.start()+token.start(),m.start()+token.end(),
                          word[:-4]+next(iter(choices)),'spelling','jamo_final')
            replacement=vowel_fix(s,token.start(),token.end())
            if replacement:
                offer(m.start()+token.start(),m.start()+token.end(),replacement,'spelling','jamo_vowel')
    # Distinct routes can propose the same edit (style_core and v28).
    return list({(e['start'],e['end'],e['replacement']):e for e in candidates}.values())

def surface_evidence(s,t,edits,required=()):
    from clre import unified_editorial as u,style_core
    checks=u.pair_evidence(s,t,edits,required)
    if not checks['scope_markers'] and any(e['rule']=='spacing_su_edge' for e in edits):
        # Treat terminal punctuation and end of input as word boundaries
        # for scope_trace's literal-space lookahead. Never alter model input.
        def trace(value):
            return style_core.scope_trace(re.sub(r'(?=[.!?\r\n]|$)',' ',value))
        checks['scope_markers']=(style_core.MARKERS.findall(s)==style_core.MARKERS.findall(t)
                                 and trace(s)==trace(t))
    return all(checks.values())

def window_proof(s,patch,a,b,genre):
    # Independently regenerate the local span from the original. Never
    # accept a rule name by itself as evidence of a licensed change.
    rule=patch['rule']
    if len(s)>180 or not rule.startswith(WINDOW_PREFIXES):
        return None
    window=predicate_windows(s,genre) if rule.startswith('frame_') else orthographic_windows(s)
    if (a,b,patch['replacement'],patch['edit_type'],rule) not in window:return None
    if rule.startswith('spelling_'):
        # Short-window evidence must include two independent checkpoints.
        # Do not substitute a corrupt sentence-level decoder output.
        votes=sum(editor(name).raw(s[a:b])==patch['replacement'] for name in
            ('extended_42_v28','extended_73_v28','gap_42_v29','gap_73_v29'))
        if votes<2:return None
        # A short, unambiguous dictionary word can score poorly in a
        # sentence comparison. Certify it separately with the ZIP's own
        # rule, three token decodes, and an independent invariant check.
        if rule=='spelling_myeochil' and votes>=3:
            from clre import extended_editor as ext, style_core
            target=s[:a]+patch['replacement']+s[b:]
            if (not re.search(engine.guard,s) and not style_core.SCOPE.search(s)
                and (rule,target) in ext.orthographic_paths(s)
                and ext.verify(s,target)['status']!='mismatch'):
                return 'dictionary_token'
    return rule

def surface_checks(s,t,patch,lo,proof=None):
    a,b=patch['start']-lo,patch['end']-lo
    edit=dict(patch,start=a,end=b)
    if not (0<=a<b<=len(s) and s[a:b]==patch['original'] and
            s[:a]+patch['replacement']+s[b:]==t):return ['span']
    if patch['edit_type']=='spacing' and s.replace(' ','')!=t.replace(' ',''):return ['spacing']
    if not surface_evidence(s,t,[edit]):return ['surface']
    if proof:
        from clre import unified_editorial as u
        if not u.context_audit(s,t)['passed']:return ['context']
    if not engine.stable54(s,t) or re.findall(engine.facts,s)!=re.findall(engine.facts,t):return ['facts']
    flags=engine.old.prev.compare(s,t)['flags']
    # The unrecognized ending has no tense tag until the single missing
    # coda is restored. A reverse typo injection is not a valid rewrite.
    # The join still requires neural agreement or an exact short-form proof.
    if flags and not ((patch['rule']=='jamo_final' or proof=='spelling_dwaet') and flags==['시제']):return flags
    delta=engine.review.delta(s,t)
    if delta==['대상'] and proof in ('boundary_modal','frame_nominal','frame_activity','frame_contracted'):
        # The frame extractor counts an adnominal -을 as an object, and
        # light verbs introduce an extra object. Check the complete ordered
        # object list outside this single, independently regenerated span.
        def objects(value):return engine.review.frame(value)['대상']
        before=objects(s[:a])
        after=objects(s[b:])
        if (objects(s)==before+objects(edit['original'])+after and
            objects(t)==before+objects(edit['replacement'])+after):return []
    return delta

def paragraph_checks(before,after):
    from clre import unified_editorial as u
    def paragraphs(s):
        return re.split(r'(\r?\n[ \t]*\r?\n)',s)
    a,b=paragraphs(before),paragraphs(after)
    if len(a)!=len(b) or a[1::2]!=b[1::2]:return False
    for s,t in zip(a[::2],b[::2]):
        if s==t:continue
        if (not u.context_audit(s,t)['passed'] or engine.review.delta(s,t)
            or engine.review.penalty(engine.review.rhythm(t))>engine.review.penalty(engine.review.rhythm(s))
            or engine.verify(s,t)['state']!='pass' or engine.verify(t,s)['state']!='pass'):return False
    return True

def editor_preview(text,required,edits):
    from clre import unified_editorial as u,sem10
    def compose(parts):
        t,_=u.compose(text,parts)
        # The 1000 character limit belongs to input and individual model
        # calls. Only evidenced spaces may grow the output past that limit.
        spaces=sum(max(0,len(e['replacement'])-len(e['original'])) for e in parts
                   if e['edit_type']=='spacing')
        if len(t)>1000+spaces:return None
        if not engine.stable54(text,t) or re.findall(engine.facts,text)!=re.findall(engine.facts,t):return None
        if not surface_evidence(text,t,parts,required):return None
        if not u.context_audit(text,t)['passed']:return None
        # Only the certified local changes to the object frame are expected.
        # Keep all other document-level role, subject and polarity vetoes.
        roles,_=u.compose(text,[e for e in parts if e['rule'] in ('boundary_modal','frame_nominal','frame_activity','frame_contracted')])
        if engine.review.delta(roles,t):return None
        # All affected sentences already passed individual checks. Full-text
        # marker comparisons have no neural input size limit. Account for
        # the authorized spelling restorations before comparing tense.
        # The ZIP tense marker omits contracted -졌습니다. Only the
        # separately checked past-to-past frame can account for this delta.
        baseline,_=u.compose(text,[e for e in parts if e['rule'] in ('jamo_final','spelling_dwaet','frame_activity','frame_contracted')])
        if sem10.reasons(baseline,t) or sem10.reasons(t,baseline):return None
        # Validate style against the exact document after spelling/spacing
        # corrections. An optional phrase must never displace a verified fix.
        core=[e for e in parts if e['edit_type']!='style' or e['rule']=='rank56' or e['rule'].startswith('frame_')]
        if len(core)!=len(parts):
            before,_=u.compose(text,core)
            if (engine.verify(before,t)['state']!='pass' or engine.verify(t,before)['state']!='pass'
                or not paragraph_checks(before,t)):return None
        return t
    if not edits:return dict(text=text,ids=[])
    preview=compose(edits)
    if preview is None:
        # Reject the conflicting change without losing unrelated corrections.
        kept=[]
        preview=text
        for e in edits:
            attempt=compose(kept+[e])
            if attempt is not None:
                preview=attempt
                kept.append(e)
        edits=kept
    return dict(text=preview,ids=[e['id'] for e in edits])
`;

// Only for a ZIP-licensed surface change that also passes the invariant
// checks. Require Pair33 and a majority, never ignore a strong change alert.
export function surfaceAgreement({labels,alerts}) {
  const values=Object.values(labels);
  return values.length>=2 && !alerts.length && labels.pair33==='equivalent' &&
    values.filter(v=>v==='equivalent').length>values.length/2;
}

// A local inflection or boundary proof is separate from a free paraphrase.
// Keep the raw warnings. Require agreement in both directions from the
// three v24 networks in addition to the evidence for the specific operation.
export function windowAgreement(evidence,baseline) {
  const {window,labels,reverseLabels,scores,alerts}=evidence;
  const contextual=['semantic_pair_v24','semantic_pair_73_v24','semantic_features_42_v24'];
  const gains=['editorial_rank_v50','rank_r4','rank_r5'].filter(k=>
    scores.preference[k]>baseline.preference[k]).length;
  if (window==='dictionary_token' && gains===3 &&
      alerts.every(k=>k==='sem10'||k==='pair33') &&
      contextual.filter(k=>labels[k]==='equivalent' && reverseLabels?.[k]==='equivalent').length>=2)
    return true;
  if (!window || !contextual.every(k=>labels[k]==='equivalent' && reverseLabels?.[k]==='equivalent') ||
      !(scores.r54>=.8))return false;
  if (window==='spelling_dwaet' || window==='spelling_myeochil' || window==='dictionary_token')
    return scores.r55>=.8 && alerts.every(k=>k==='sem10'||k==='pair33');
  if (window==='pair19_final')return surfaceAgreement(evidence);
  // A validated counter boundary moves only a space. Unanimous two-way
  // meaning and both verifiers allow one ranker to prefer the source.
  if (window==='boundary_counter' && gains>=2 && scores.r55>=.8 && !alerts.length &&
      equivalentStyle(labels) && equivalentStyle(reverseLabels))return true;
  const improved=gains===3;
  if (window.startsWith('boundary_'))return improved;
  return window.startsWith('frame_') && improved && scores.r55>=.8 && !alerts.length;
}

export function equivalentStyle(labels) {
  const semantic=['sem10','pair33','semantic_pair_v24','semantic_pair_73_v24','semantic_features_42_v24'];
  return semantic.every(name=>labels?.[name]==='equivalent');
}

// R56's rankers order alternatives, not probabilities of correctness.
// Compare with the same sentence unchanged, after the semantic checks.
export function styleBenefit(span,{labels,reverseLabels,scores},baseline) {
  const rankers=['editorial_rank_v50','rank_r4','rank_r5'];
  const structural=(span.rule==='decoder42_object' && span.benefit==='lead') ||
    (span.rule==='decoder47_time' && span.benefit==='split');
  return equivalentStyle(labels) && (!span.benefit || (structural && equivalentStyle(reverseLabels))) &&
    rankers.every(name=>scores.preference[name]>baseline.preference[name]) &&
    (span.varied || structural || (scores.style>baseline.style && scores.purpose>baseline.purpose));
}

// Native options cover a complete sentence, even when only an interior
// phrase changed. Retain a word as an anchor on deletion, and never move
// an endpoint into a Korean word or split a code point.
function nativeSpan(start,end,original,replacement){
  const a=original.split(' '),b=replacement.split(' ');
  let left=0,right=0;
  const limit=Math.min(a.length,b.length)-1;
  while(left<limit && a[left]===b[left])left++;
  while(left+right<limit && a.at(-right-1)===b.at(-right-1))right++;
  const from=a.slice(left,a.length-right).join(' '),to=b.slice(left,b.length-right).join(' ');
  if(!from || !to || !left || !right)return {start,end,original,replacement};
  const offset=start+[...a.slice(0,left).join(' ')].length+1;
  return {start:offset,end:offset+[...from].length,original:from,replacement:to};
}

// Preserve the complete native audit for comparison. Only a verified subset
// of its selected IDs is allowed into the independently composed user result.
export async function editorPlan(audit,rows,chars,spans,compose,prior=new Set()) {
  const pool=[], notes=[];
  const selected=new Set(audit.previewIds);
  for (const row of rows) for (const c of row.candidates) {
    if (c.surface && c.evidence.reasons.length) {
      const reasons=c.evidence.reasons;
      notes.push({n:c.n,reason:reasons.includes('protected')?'보호 범위에 포함되어 보류':
        reasons.includes('meaning')?'의미 보존 근거가 충분하지 않아 보류':'표기 검증에서 보류'});
      continue;
    }
    const inherited=c.nativeIds.some(id=>prior.has(id));
    const option=c.nativeIds.filter(id=>selected.has(id) || prior.has(id)).map(id=>audit.options[id])
      .find(o=>o.state==='pass');
    if (c.state==='pass' && c.styleSpan && !row.locked && !c.nativeIds.length) {
      const {varied,benefit,...span}=c.styleSpan;
      pool.push({...span,id:c.id,last:c.n,priority:3,edit_type:'style',
        reason:varied?'앞 문장과 같은 어미가 반복돼서 표현을 더 짧게 다듬었어요.':span.reason});
      continue;
    }
    if (c.state==='inspect' || (c.state==='selected' && !option)) {
      notes.push({n:c.n,reason:'검토 권장',text:c.target});
      continue;
    }
    if (row.locked || !c.target || c.state==='held') continue;
    if (c.patch && !c.evidence.reasons.length) {
      const {patch}=c;
      const spelling=patch.edit_type==='spelling';
      const reason=patch.rule==='frame_nominal'?'동작을 나타내는 명사를 서술어로 바꿨어요.':
        patch.rule==='frame_passive'?'피동 표현이 겹쳐 한 번만 썼어요.':
        ['frame_activity','frame_contracted'].includes(patch.rule)?'시간보다 행동을 강조하려면 더 짧게 쓸 수 있어요.':
        patch.rule==='jamo_final'||patch.rule==='pair19_final'?'어미의 받침을 바로잡았어요.':
        patch.rule==='jamo_vowel'?'잘못 입력한 모음을 바로잡았어요.':
        patch.rule.startsWith('spacing_su')?'의존 명사 ‘수’는 앞말과 띄어 써요.':
        spelling?'맞춤법과 문맥을 확인했어요.':'원문의 글자를 유지하고 띄어쓰기를 다듬었어요.';
      pool.push({...patch,id:c.id,last:c.n,priority:spelling?0:patch.edit_type==='spacing'?1:2,
        reason});
    } else if (option && !c.patch) {
      const start=spans[c.n-1][0], end=spans[c.end-1][1];
      if (rows.slice(c.n-1,c.end).some(r=>r.locked)) continue;
      const original=chars.slice(start,end).join('');
      // Contracting a locative alone does not correct a mistake. Keep
      // the native audit but don't trigger a rewrite of an otherwise clean draft.
      if (original!==c.target && original.replace(/(어디|여기|거기|저기)에서/gu,'$1서')===c.target) continue;
      const spacing=original.replaceAll(' ','')===c.target.replaceAll(' ','');
      pool.push({id:c.id,n:c.n,last:c.end,start,end,original,replacement:c.target,
        edit_type:spacing?'spacing':option.kind==='표기'?'spelling':'style',
        priority:2,rule:inherited?'rank56_prior':'rank56',reason:option.kind});
    }
  }
  // Prefer a reversible word correction to a competing sentence rewrite.
  // Multiple independent word edits, including repeated words, may coexist.
  const chosen=[];
  for (const e of pool.sort((a,b)=>a.priority-b.priority || a.start-b.start || a.id-b.id)) {
    if (chosen.some(old=>old.start<e.end && e.start<old.end)) {
      notes.push({n:e.n,reason:'다른 제안과 범위가 겹쳐 보류'});
    } else chosen.push(e);
  }
  // Narrow only after arbitration: it must not make a previously
  // conflicting candidate eligible.
  for(const e of chosen)if(['rank56','rank56_prior'].includes(e.rule) && e.n===e.last && e.edit_type==='style' &&
      !/[\r\n]/u.test(e.replacement))Object.assign(e,nativeSpan(e.start,e.end,e.original,e.replacement));
  const {text:preview,ids}=await compose(chosen);
  const accepted=new Set(ids), edits=[];
  for (const {priority,...e} of chosen) {
    if (accepted.has(e.id)) edits.push({...e,state:'pass'});
    else notes.push({n:e.n,reason:'문서 전체 검증에서 보류'});
  }
  edits.sort((a,b)=>a.start-b.start);
  let cursor=0,check='';
  for (const e of edits) {
    if (cursor>e.start || e.start>=e.end || chars.slice(e.start,e.end).join('')!==e.original)
      throw Error('R56 최종 교정 범위 오류');
    check+=chars.slice(cursor,e.start).join('')+e.replacement;
    cursor=e.end;
  }
  if (check+chars.slice(cursor).join('')!==preview || edits.length!==ids.length)
    throw Error('R56 최종 교정문 불일치');
  return {preview,edits,notes};
}
