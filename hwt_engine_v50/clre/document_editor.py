"""Stateless document review with source-bound edit IDs, exact offsets and rollback."""
import hashlib
import json
import re
from difflib import SequenceMatcher
from .style_core import candidates,select,invariants,diagnostics,GENRES
from .reconstruction import PROTECTED
from .quality import NUM,URL,QUOTE,audit
from .unified import VERSION,validate_text

# Match complete quoted or bracketed regions before segmenting. If delimiters remain
# unmatched, conservatively block all edits in the document.
PAIRS={'"':'"','“':'”','‘':'’','「':'」','『':'』','`':'`',"'":"'",'<':'>','(' : ')','[':']'}
CLOSERS=set(PAIRS.values())

def protected_spans(text):
    spans=[]; stack=[]
    for i,ch in enumerate(text):
        if stack and ch==stack[-1][0]:
            _,start=stack.pop()
            if not stack: spans.append((start,i+1))
        elif ch in PAIRS:
            # Literal punctuation inside a quotation is not a nested delimiter.
            if stack and stack[-1][0] in ('"','”','’','」','』','`'): continue
            stack.append((PAIRS[ch],i))
        elif ch in CLOSERS:
            if stack and stack[-1][0] in ('"','”','’','」','』','`'): continue
            return [(0,len(text))],True
    if stack: return [(0,len(text))],True
    spans.extend((m.start(),m.end()) for m in re.finditer(r'https?://[^\s]+|www\.[^\s]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}',text,re.I))
    return sorted(spans),False

def units(text,spans):
    # Newlines remain untouched; decimals/URLs/quoted punctuation never split a token.
    mask=bytearray(len(text))
    for a,b in spans: mask[a:b]=b'\x01'*(b-a)
    boundaries=[0]; paragraph=0
    for m in re.finditer(r'\r\n|\r|\n|[.!?](?=\s|$)',text):
        if not mask[m.start()]: boundaries.append(m.end())
    if boundaries[-1]!=len(text): boundaries.append(len(text))
    result=[]; previous_end=0
    for a,b in zip(boundaries,boundaries[1:]):
        s=text[a:b]; start=a+len(s)-len(s.lstrip()); end=b-(len(s)-len(s.rstrip()))
        if start>=end: continue
        paragraph+=len(re.findall(r'\r?\n[ \t]*\r?\n',text[previous_end:start]))
        result.append(dict(id=len(result),paragraph=paragraph,start=start,end=end,text=text[start:end],protected=any(mask[start:end])))
        previous_end=end
    return result

def source_hash(text): return hashlib.sha256(text.encode('utf-8')).hexdigest()
def edit_id(digest,genre,c):
    return hashlib.sha256(json.dumps([VERSION,digest,genre,c['start'],c['end'],c['original'],c['replacement'],c['rule']],ensure_ascii=False).encode()).hexdigest()[:24]

def compose(text,edits):
    parts=[]; pos=0; delta=0; mapped=[]
    for c in sorted(edits,key=lambda x:x['start']):
        a,b=c['start'],c['end']
        if not 0<=pos<=a<b<=len(text) or text[a:b]!=c['original']: raise ValueError('invalid or overlapping edit')
        parts.extend((text[pos:a],c['replacement'])); pos=b
        mapped.append({**c,'preview_start':a+delta,'preview_end':a+delta+len(c['replacement'])})
        delta+=len(c['replacement'])-(b-a)
    parts.append(text[pos:]); return ''.join(parts),mapped

def document_context(text,rows):
    return {'paragraphs':len({r['paragraph'] for r in rows}), 'units':len(rows), 'long_units':sum(len(r['text'])>100 for r in rows), 'protected_facts':[{'kind':k,'start':m.start(),'end':m.end(),'text':m.group()} for k,rx in [('number',NUM),('url',URL),('quote',QUOTE)] for m in rx.finditer(text)], 'diagnostics':diagnostics(text), 'formal_endings':sum(bool(re.search(r'(?:습니다|입니다|합니다)[.!?]$',u['text'])) for u in rows), 'specificity_questions':['원문에 명시된 실적·수치·사례가 있는지 확인하세요. 없는 성과는 추가하지 않습니다.'] if not NUM.search(text) else [], 'coreference_resolved':False}

def review_document(text,genre='resume',allow_structure=False,required=(),use_router=False):
    validate_text(text)
    if genre not in GENRES: raise ValueError('unsupported genre')
    if len(required)>100 or any(not isinstance(s,str) or not s or s not in text for s in required): raise ValueError('invalid required span')
    spans,unmatched=protected_spans(text); rows=units(text,spans); digest=source_hash(text); edits=[]; routing_calls=0
    # Bounded full document scanning; optional existing neural router only for eligible sentences.
    for u in rows:
        if u['protected'] or PROTECTED.search(u['text']): u['status']='protected'; continue
        local=select(candidates(u['text'],genre,allow_structure))
        local=[c for c in local if not any(r in c['original'] and r not in c['replacement'] for r in required)]
        if not local and use_router and len(u['text'])<=180 and routing_calls<50:
            from .edit_router import route
            routing_calls+=1
            try: result=route(u['text'],allow_structure=allow_structure)
            except ValueError: result={}
            s=result.get('suggestion')
            if s and result.get('status')=='review_required' and all(invariants(u['text'],s).values()):
                local=[dict(start=0,end=len(u['text']),original=u['text'],replacement=s,rule='legacy_router',reason='기존 라우터 검토 제안',checks=invariants(u['text'],s),structure=False,priority=1)]
        preview,_=compose(u['text'],local)
        if not all(invariants(u['text'],preview).values()): local=[]
        if local and len(u['text'])<=180 and len(preview)<=180 and '\n' not in u['text'] and '\r' not in u['text']:
            from .structural_semantic import structural_compare
            if structural_compare(u['text'],preview)['status']=='structural_warning': local=[]
        u['status']='review_required' if local else 'unchanged'
        for c in local:
            c={**c,'start':u['start']+c['start'],'end':u['start']+c['end'],'unit':u['id'],'paragraph':u['paragraph']}
            c['id']=edit_id(digest,genre,c); edits.append(c)
    preview,edits=compose(text,edits); checks=invariants(text,preview); checks['required']=audit(text,preview,required)['passed']
    rollback=not all(checks.values())
    if rollback: preview=text; edits=[]
    return dict(version=VERSION,original=text,output=text,preview=preview,source_sha256=digest,genre=genre,allow_structure=allow_structure,required=list(required),use_router=use_router,status='rolled_back' if rollback else 'review_required' if edits else 'unchanged',edits=edits,units=rows,context=document_context(text,rows),checks=checks,unmatched_delimiter=unmatched,router_calls=routing_calls,applied=False,semantic_equivalence_verified=False,external_api_calls=0,offset_unit='unicode_codepoint',changed_units=len({e['unit'] for e in edits}))

def accept_document(text,selected_ids,expected_sha256,genre='resume',allow_structure=False,required=(),use_router=False):
    if source_hash(text)!=expected_sha256: raise ValueError('source has changed')
    if len(selected_ids)!=len(set(selected_ids)): raise ValueError('duplicate edit ID')
    report=review_document(text,genre,allow_structure,required,use_router)
    available={e['id']:e for e in report['edits']}
    if any(i not in available for i in selected_ids): raise ValueError('unknown or stale edit ID')
    output,edits=compose(text,[available[i] for i in selected_ids]); checks=invariants(text,output); checks['required']=audit(text,output,required)['passed']
    if not all(checks.values()): return dict(status='rolled_back',output=text,edits=[],checks=checks,applied=False,semantic_equivalence_verified=False)
    return dict(status='user_selected',output=output,edits=edits,checks=checks,applied=bool(edits),semantic_equivalence_verified=False)
