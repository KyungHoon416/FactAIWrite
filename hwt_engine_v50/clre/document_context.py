"""Request-local document context. Evidence, not resolved coreference or semantic proof."""
import re
from collections import defaultdict, Counter
from .discourse import analyze, CUES, FIRST, FOLLOW, TASK_OBJECTS, particle
from .korean_nlp import analyze_clause
from .quality import audit, NUM, URL, QUOTE
from .semantic import signature

REF = re.compile(r'(?<![가-힣])(?:해당|이러한|그러한|이것|그것|이 내용|그 내용|이 결과|그 결과|이 자료|그 자료|그 후|그 뒤)(?=\s|[.,!?]|[은는이가을를]|$)')
ENDING = re.compile(r'(?:습니다|입니다|습니까|세요|어요|아요|한다|했다|된다|이다|다)[.!?]$')


def marker_trace(text):
    """Ordered explicit reference and discourse markers, including across paragraphs."""
    units,_ = analyze(text)
    return [(u.paragraph, m.group()) for u in units for m in REF.finditer(u.text)], [(u.paragraph,u.role,u.cue) for u in units if u.cue and u.role in CUES and u.cue in CUES[u.role]]


def context_audit(source, output):
    a,b=marker_trace(source),marker_trace(output)
    checks={'reference_markers':a[0]==b[0], 'explicit_discourse_markers':a[1]==b[1],
            'surface_invariants':signature(source)==signature(output), 'surface_audit':audit(source,output)['passed']}
    return {'checks':checks,'passed':all(checks.values()),'semantic_equivalence_verified':False}


def analyze_context(text):
    units,_=analyze(text)
    paragraphs=defaultdict(list); mentions=defaultdict(list); references=[]; links=[]; repeated=defaultdict(list); styles=defaultdict(list)
    recent=[]; topic_counts=defaultdict(Counter)
    for u in units:
        paragraphs[u.paragraph].append(u)
        repeated[u.text].append(u.id)
        e=ENDING.search(u.text)
        if e:
            ending=e.group(); label='formal_polite' if ending.startswith(('습니다','입니다','습니까')) else 'polite' if ending.startswith(('세요','어요','아요')) else 'plain'
            styles[label].append(u.id)
        if u.cue and u.role in CUES and u.cue in CUES[u.role] and u.id:
            p=units[u.id-1]
            links.append({'source':p.id,'target':u.id,'kind':u.role,'cue':u.cue,'cross_paragraph':p.paragraph!=u.paragraph,'status':'cue_only'})
        # Only previous two units, never infer which mention a pronoun denotes.
        for m in REF.finditer(u.text):
            candidates=[x for x in recent if 0<u.id-x['unit']<=2 and 0<=u.paragraph-x['paragraph']<=1]
            if m.group() in ('그 후','그 뒤','그 결과','이 결과'):
                candidates=[{'unit':p.id,'paragraph':p.paragraph,'start':p.start,'end':p.end,'text':p.text,'role':'prior_statement'} for p in units[max(0,u.id-2):u.id] if u.paragraph-p.paragraph<=1 and not p.protected]
            references.append({'unit':u.id,'start':u.start+m.start(),'end':u.start+m.end(),'text':m.group(),'status':'unresolved','candidates':candidates[-6:] if not u.protected else []})
        if not u.protected:
            g=analyze_clause(u.text,u.start)
            if g['status']=='heuristic_graph':
                for n in g['nodes']:
                    if n['role'] in ('subject','topic','object','recipient') and 'stem_surface' in n:
                        x={'unit':u.id,'paragraph':u.paragraph,'start':n['start'],'end':n['marker_start'],'text':n['stem_surface'],'role':n['role']}
                        mentions[x['text']].append(x); recent.append(x); topic_counts[u.paragraph][x['text']]+=1
        recent=[x for x in recent if u.id-x['unit']<2]
    facts=[{'kind':kind,'text':m.group(),'start':m.start(),'end':m.end()} for kind,rx in [('number',NUM),('url',URL),('quotation',QUOTE)] for m in rx.finditer(text)]
    blocks=[]
    for p,us in paragraphs.items():
        # Extractive hints only: repeated argument spans, not inferred topics.
        terms=[{'text':t,'count':n} for t,n in topic_counts[p].items()]
        terms.sort(key=lambda x:(-x['count'],x['text']))
        blocks.append({'paragraph':p,'start':us[0].start,'end':us[-1].end,'units':[u.id for u in us],'topic_hints':terms[:5]})
    return {'paragraphs':blocks,'mention_groups':[{'text':t,'mentions':xs} for t,xs in mentions.items()], 'references':references,'discourse_links':links,'repeated_sentences':[{'text':s,'units':ids,'policy':'review_only'} for s,ids in repeated.items() if len(ids)>1], 'style_endings':dict(styles),'mixed_endings':len(styles)>1,'protected_facts':sorted(facts,key=lambda x:x['start']),'offset_unit':'unicode_codepoint','coreference_resolved':False,'semantic_equivalence_verified':False}


def linked_candidate(text, previous, current):
    """Local continuity rule: explicit earlier plan and immediate follow-up in same paragraph.
    No merging, no pronoun substitution, no deletion of connective or argument.
    """
    if previous is None or previous.paragraph!=current.paragraph or previous.protected or current.protected: return None
    if not re.fullmatch(r'[ \t]+',text[previous.end:current.start]): return None
    a,b=FIRST.fullmatch(previous.text),FOLLOW.fullmatch(current.text)
    if not a or not b or a['object'] not in TASK_OBJECTS: return None
    if a['particle']!=particle(a['object']) or b['particle']!=particle(b['object']): return None
    candidate=f"{b['cue']} {b['object']}{b['particle']} {b['next']}하겠습니다."
    if not context_audit(current.text,candidate)['passed']: return None
    return {'candidate':candidate,'rule':'context_linked_plan','source_unit':previous.id,'target_unit':current.id,'policy':'auto'}
