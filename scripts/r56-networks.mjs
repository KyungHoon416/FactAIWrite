// Optional, local-only evaluation of the neural weights shipped alongside rank56.
// No model is trained here. A completed decoder self-test is not a document edit.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { proofreadingBridge, editorPlan, surfaceAgreement, windowAgreement, equivalentStyle, styleBenefit } from './r56-proofreading.mjs';
import { paragraphBridge } from './r56-paragraphs.mjs';

// The two baseline checkpoints duplicate jamo_aug (including vocabulary and
// action order). Seven r*_experiment files are exact copies of clre weights.
// The r15_experiment Transformer is different and must run separately.
export function networkJobs(resource) {
  const models = readdirSync(join(resource,'../models')).filter(name =>
    name !== 'editorial_ranker.json' && !/^(baseline_|semantic_|editorial_rank_|edit_router_)/.test(name)).sort();
  const sequential = models.filter(n => /^(control|coverage|pointer|style)_/.test(n));
  const taggers = models.filter(n => !sequential.includes(n));
  if (taggers.length !== 21 || sequential.length !== 7) throw Error('R56 모델 목록이 일치하지 않습니다.');
  // Balance the longer autoregressive decodes over two workers.
  return [['edit',taggers],['edit',sequential.filter((_,i) => i%2 === 0)],
    ['edit',sequential.filter((_,i) => i%2 === 1)],['templates']];
}

// Executed through stdin/private pipes using the original ZIP modules. The ZIP
// stays read-only. We keep only model instances between documents in a batch.
export const networkBridge = String.raw`
from functools import lru_cache
from pathlib import Path
model_dir = Path(sys.argv[2]).parent / 'models'
${proofreadingBridge}
${paragraphBridge}

@lru_cache(None)
def editor(name):
    from clre import neural_editor, morph_editor, attention_editor, extended_editor
    from clre import gap_editor, pointer_editor, coverage_editor
    loaders = {'v20':neural_editor.NeuralEditor, 'v22':morph_editor.MorphEditor,
        'v23':attention_editor.AttentionEditor, 'v26':attention_editor.AttentionEditor,
        'v27':attention_editor.AttentionEditor, 'v28':extended_editor.ExtendedEditor,
        'v29':gap_editor.GapEditor, 'v30':pointer_editor.PointerEditor,
        'v31':coverage_editor.CoverageEditor, 'v50':pointer_editor.PointerEditor}
    return loaders[name.split('_')[-1]].load(model_dir / name)

def edit_jobs(rows,names):
    from clre.neural_editor import MAX_LENGTH
    models, proposals = {}, []
    for name in names:
        obj = editor(name)
        runs = copies = invalid = 0
        for n,s in enumerate(rows,1):
            if len(s)>MAX_LENGTH:
                continue
            out = obj.generate(s)
            # Constrained encoders can return "copy" without running the net.
            # In that case also execute raw inference for diagnostics only.
            raw = not out.get('model_scored',True)
            t = obj.raw(s) if raw else out['candidate']
            runs += 1
            if t == s:
                copies += 1
            elif not out.get('terminated',True) or not t.strip() or len(t)>MAX_LENGTH or '\n' in t or '\r' in t:
                invalid += 1
            else:
                proposals.append([n,t,name,raw])
        models[name] = dict(document=runs,copy=copies,invalid=invalid,overLimit=len(rows)-runs)
    return dict(models=models,proposals=proposals)

@lru_cache(None)
def experiment15():
    from clre import transformer15
    load=transformer15.load.__wrapped__
    scope=dict(vars(transformer15),ROOT=model_dir.parent/'r15_experiment')
    return types.FunctionType(load.__code__,scope)()

def structure_paths(s,models):
    # Reuse small, typed fragments of R56's slot plans. Do not copy any
    # subjects, actions or objects from the decoder's example sentences.
    from clre import korean_nlp as ko,review45,structure47,style_core,unified_editorial as u,split35,flow17
    if len(s)>180 or not re.fullmatch(r'[가-힣 ,]+\.',s) or style_core.SCOPE.search(s):return
    def decode(mod,forms,version,tag,variant):
        roles=tuple(forms[tag][1])
        stats=models['decoder'+str(version)]
        stats['document']=stats.get('document',0)+1
        return roles,mod.decode(tag,roles,variant)
    def path(start,end,value,rule,benefit,reason):
        return dict(start=start,end=end,original=s[start:end],replacement=value,
                    rule=rule,benefit=benefit,reason=reason)

    # A shared action governs a coordinated object. Move its existing
    # ordering adverb ahead of the entire object, never out of the clause.
    m=re.search(r'(?<!\S)([가-힣]{1,12}[은는]) ([가-힣]{2,12}[과와] (?:[가-힣]{1,10}[한된의] )?([가-힣]{2,12}[을를])) ([가-힣]+) ([가-힣]{2,10})하고,? ',s)
    if (m and m[4] in ko.ADVERBS and s.split().count(m[4])==1
        and ko._particle(m[1])[2]=='topic' and ko._particle(m[3])[2]=='object'
        and re.fullmatch(review45.patterns['행동'],m[5])
        and not re.search(engine.guard,s) and not u.RISK.search(s)):
        roles,ops=decode(review45,review45.forms45,42,'기준',1)
        slot='#'+str(roles.index('대상'))
        if slot in ops and ops[ops.index(slot)-2:ops.index(slot)]==[m[4],'_']:
            yield path(m.start(2),m.end(4),m[4]+' '+m[2],'decoder42_object','lead',
                       '두 대상을 나열하기 전에 ‘'+m[4]+'’를 두어 순서를 분명히 했어요.')

    # Split only a long, present-tense statement with an explicit time
    # change. Keep the complete subject and every time/uncertainty marker.
    rhythm=review45.rhythm(s)
    if not rhythm['long'] or s.count(', ')!=1 or not s.endswith('고 있습니다.'):return
    m=re.search(r'(?<!\S)([가-힣]{1,12}[이가]) (있어|있으며), (([가-힣]{2,6}?)(?:에는|는|은)) ',s)
    if (not m or ko._particle(m[1])[2]!='subject'
        or min(len(s[:m.start(2)].split()),len(s[m.start(3):].split()))<5):return
    if not (m[4] in ko.TIME or re.match(dict(split35.RULES)['현재 역할'],m[3]+' ')
            or (m[4]=='최근' and m[4] in flow17.DATA['weights'])):return
    # A descriptive subject ending in 경우가 is retained verbatim. Still
    # reject conditional constructions elsewhere, including 경우에는.
    guarded=s[:m.start(1)]+s[m.end(1):] if m[1]=='경우가' else s
    if re.search(engine.guard,guarded):return
    _,ops=decode(structure47,structure47.forms47,47,'현재역할',0)
    if '#3' not in ops:return
    boundary=ops[ops.index('#3')-3:ops.index('#3')]
    if boundary!=['있습니다','.','_']:return
    change=path(m.start(1),m.end(3),m[1]+' '+''.join(boundary[:2])+' '+m[3],
                'decoder47_time','split','시점이 바뀌는 곳에서 긴 문장을 나눴어요. 앞뒤 내용이 자연스럽게 이어지는지 확인해 주세요.')
    target=s[:change['start']]+change['replacement']+s[change['end']:]
    if review45.penalty(review45.rhythm(target))<review45.penalty(rhythm):yield change

def templates(text,required,genre,rows):
    from clre import transformer11 as t11, transformer13, transformer15, gen30
    from clre import generate39, retry40, review45, structure47, unified_editorial
    models, proposals = {}, []
    spans = list(re.finditer(engine.line,text))
    for load,name in [(t11.load,'transformer11'),(transformer13.load,'transformer13'),
                      (transformer15.load,'transformer15'),(experiment15,'r15_experiment')]:
        net,meta = load()
        result = t11.candidates(text,required,model=(net,meta))
        edits = result['edits']
        attempts=len(edits)+result.get('skipped',0)
        # These models accept only a fixed vocabulary of phrase keys. With
        # no match, check a supplied key separately and discard its output.
        if not attempts:
            key = meta['sources'][0]
            seq=net.generate(t11.pad([t11.source_ids([key],meta)]),32)[0]
            if not t11.unpack(seq,[key],meta):raise ValueError()
        models[name] = dict(document=attempts,check=int(not attempts))
        for e in edits:
            for n,m in enumerate(spans,1):
                if m.start()<=e['start']<e['end']<=m.end():
                    t=text[m.start():e['start']]+e['target']+text[e['end']:m.end()]
                    proposals.append([n,t,name,False])
                    break
    matched=0
    for n,s in enumerate(rows,1):
        for m in re.finditer(gen30.PAT,s):
            stem,form=m.groups()
            if any(ch not in gen30.model()['vocab'] for ch in form):continue
            suffix=gen30.decode(form)
            matched+=1
            if suffix and suffix==gen30.expected(stem,form):
                proposals.append([n,s[:m.start()]+stem+suffix+s[m.end():],'gen30',False])
    if not matched:
        # Use a suffix from the original engine grammar as a readiness check.
        if any(ch not in gen30.model()['vocab'] for ch in '하기 위하여'): raise ValueError()
        if not gen30.decode('하기 위하여'):raise ValueError()
    models['gen30']=dict(document=matched,check=int(not matched))
    # Structural decoders take only slot labels and style IDs, never free
    # text. Exercise a registered plan even when the native route abstains.
    for mod,version,rules in [(generate39,39,generate39.RULES),(retry40,40,retry40.RULES)]:
        tag,roles,_ = rules[0]
        tokens=mod.decode(tag,tuple(roles),0)
        models['decoder'+str(version)] = dict(check=1,tokens=len(tokens))
    for mod,version,forms in [(review45,42,review45.forms45),(structure47,47,structure47.forms47)]:
        tag=next(iter(forms))
        tokens=mod.decode(tag,tuple(forms[tag][1]),0)
        models['decoder'+str(version)] = dict(check=1,tokens=len(tokens))
    models['net56']=dict(check=1,tokens=len(engine.decode56(0)))
    # Include the ZIP's own bounded editorial proposals. Rebase every edit
    # on its original span so repetitions never collapse into a single row.
    editorial=unified_editorial.review(text,genre,True,required,use_router=True,use_generator=True)
    patches=surface_paths(text,spans,editorial,genre)
    for n,m in enumerate(spans,1):
        local=[dict(e,start=e['start']-m.start(),end=e['end']-m.start())
               for e in editorial['edits'] if m.start()<=e['start']<e['end']<=m.end()]
        if local:
            target,_=unified_editorial.compose(m[0],local)
            proposals.append([n,target,'unified_editorial',False])
            # A rejected compound rewrite must not suppress its independently
            # licensed phrases. Each goes through the same document gates.
            if len(local)>1:
                for e in local:
                    if not e['rule'].startswith(('spacing_','spelling_')):
                        single,_=unified_editorial.compose(m[0],[e])
                        proposals.append([n,single,'unified_editorial',False])
        if genre=='resume' and not any(word in m[0] for word in required):
            for path in structure_paths(m[0],models):
                target,_=unified_editorial.compose(m[0],[path])
                proposals.append([n,target,path['rule'],False,path])
    return dict(models=models,proposals=proposals,patches=patches)

def context_jobs(text,required,genre,rows):
    from clre import signals14,flow17,pair9,pair19,review21,cadence26,edit_router
    router=edit_router.load_router()
    values=[]
    for s in rows:
        distribution=router.predict(s) if len(s)<=180 else None
        values.append(dict(role=flow17.role(s),margin=signals14.margin(s),
            family=review21.predict(s),pair=max(pair19.encode(s)),
            route=edit_router.choose(distribution,router.threshold,True)[0] if distribution else None))
    pairs=list(zip(rows,rows[1:]))
    scores=pair9.load()(pair9.inputs(pairs)).tolist() if pairs else []
    cadence=cadence26.analyze(text)
    models={name:dict(document=len(rows)) for name in ['signals14','pair19','review21']}
    # flow17.role has an explicit early exit for negative / quoted sentences.
    models['flow17']=dict(document=sum(not re.search(r'않|아니|못했|없었|[“”"]',s) for s in rows))
    models['edit_router_v32']=dict(document=sum(v['route'] is not None for v in values))
    models['pair9']=dict(document=len(pairs))
    models['cadence26']=dict(document=cadence['tested'])
    return dict(models=models,context=values,pairs=scores,cadence=cadence['groups'])

def score_pairs(pairs,genre):
    from clre import neural,editorial_rank,rank_r4,rank_r5,encoder8,purpose23
    early=neural.Ranker.load()
    ranked={'editorial_rank_v50':editorial_rank.load_ranker(),
            'rank_r4':rank_r4.load_experiment(),'rank_r5':rank_r5.load_experiment()}
    models={n:dict(document=len(pairs)) for n in [*ranked,'encoder8','purpose23','editorial_ranker','weights54','weights55']}
    scores=[]
    for s,t in pairs:
        scores.append(dict(preference={k:net.score(s,t,genre) for k,net in ranked.items()},
            legacy=early.score(s,t),style=encoder8.compare(s,t)['margin'],
            purpose=purpose23.score(s,t,purpose23.model()),
            r54=engine.predict54(s,t,engine.weights54),r55=engine.predict55(s,t,engine.weights55)))
    return dict(models=models,scores=scores)

def meaning(pairs):
    import torch
    from clre import sem10,sem33,semantic_learning as sem
    nets={n:sem.SemanticModel.load(model_dir/n/'weights.pt') for n in
          ['semantic_pair_v24','semantic_pair_73_v24','semantic_features_42_v24']}
    results=[]
    alerts=[]
    counts={n:0 for n in [*nets,'sem10','pair33']}
    for a,b in pairs:
        x=torch.tensor(sem10.features(a,b))
        labels={}
        alert=[]
        for k,net in [('sem10',sem10.load()),('pair33',sem33.model())]:
            p=net(x).softmax(0)
            labels[k]=sem10.LABELS[int(p.argmax())]
            if labels[k]=='changed' and float(p.max())>=.8:alert.append(k)
        if max(len(a),len(b))<=180 and not re.search(r'[\r\n]',a+b):
            for n,net in nets.items():
                p=net.scores(a,b)
                labels[n]=max(p,key=p.get)
                if p.get('changed',0)>=.8:alert.append(n)
        for n in labels:counts[n]+=1
        results.append(labels)
        alerts.append(alert)
    return dict(models={n:dict(document=v) for n,v in counts.items()},labels=results,alerts=alerts)

def order_input(text,genre):
    from clre import flow17,pair19,cadence26
    return dict(flow=flow17.flow(text,genre),similarity=pair19.analyze(text),
                cadence26=cadence26.analyze(text),signals=flow17.old.audit(text))

def style_span(text,lines,n,target,genre,path):
    # Recover a single typed phrase from the ZIP's grammar. The whole
    # sentence must be reproduced exactly, including the unchanged prefix.
    from clre import style_core,cadence26
    m=lines[n-1]
    s=m[0]
    if path:
        return dict(path,n=n,start=m.start()+path['start'],end=m.start()+path['end'],varied=False)
    if len(target)>=len(s):return None
    matches=[e for e in style_core.candidates(s,genre,False)
             if not e['rule'].startswith(('spacing_','spelling_'))
             and s[:e['start']]+e['replacement']+s[e['end']:]==target]
    if len(matches)!=1:return None
    e=matches[0]
    # Use Cadence26's ending feature only within the same paragraph.
    def ending(value):
        return '' if re.search(cadence26.SKIP,value) else cadence26.encode(value)[3]
    tail=ending(s)
    varied=False
    if tail and n>1 and not re.search(r'\n[ \t\r]*\n',text[lines[n-2].end():m.start()]):
        varied=ending(lines[n-2][0])==tail and not target.rstrip('.!?').endswith(tail)
        if varied and n<len(lines) and not re.search(r'\n[ \t\r]*\n',text[m.end():lines[n].start()]):
            # Don't move the same final word repetition to the next pair.
            varied=target.split()[-1].rstrip('.!?')!=lines[n][0].split()[-1].rstrip('.!?')
    return dict(n=n,start=m.start()+e['start'],end=m.start()+e['end'],original=e['original'],
                replacement=e['replacement'],rule=e['rule'],reason=e['reason'],varied=varied)

def verify_pairs(text,required,genre,items):
    from clre import order28,style24,recheck25,extended_editor
    lines=list(re.finditer(engine.line,text))
    base=order_input(text,genre)
    phrases=style24.analyze(text,required)
    checks=[]
    style_spans={}
    used=0
    for n,end,t,approved,patch,path in items:
        lo,hi=lines[n-1].start(),lines[end-1].end()
        s=text[lo:hi]
        p=text[:lo]+t+text[hi:]
        if patch:
            window=window_proof(s,patch,patch['start']-lo,patch['end']-lo,genre)
            reasons=surface_checks(s,t,patch,lo,window)
            if not window and patch['rule'].startswith(WINDOW_PREFIXES):
                reasons.append('unverified_window')
            if any(text.count(k)!=p.count(k) for k in required):reasons.append('protected')
            if not engine.stable54(text,p):reasons.append('facts')
            proof=None if reasons else short_form(s,patch,patch['start']-lo,patch['end']-lo)
            checks.append(dict(reasons=reasons,shortForm=proof,window=window))
            continue
        if len(p)>1000 or any(text.count(k)!=p.count(k) for k in required):
            checks.append(dict(reasons=['scope']))
            continue
        local=engine.verify(s,t)
        reasons=set(local['reasons'])
        if not engine.stable54(s,t):reasons.add('facts')
        if not reasons:
            reasons.update(engine.verify(text,p)['reasons'])
        if path and not reasons:
            if (n!=end or genre!='resume' or not surface_evidence(s,t,[path])
                or engine.verify(t,s)['state']!='pass' or engine.verify(p,text)['state']!='pass'
                or not paragraph_checks(text,p)):reasons.add('structure')
        # Reuse the supplied editor's independent acceptance/orthography gate
        # on the actual prediction, without re-running a different generator.
        if not reasons and s!=t and not approved:
            units,_=extended_editor.analyze(s)
            if len(s)>180 or len(units)!=1 or units[0].text!=s or re.search(r'[\r\n]',s):
                reasons.add('scope')
            else:
                decision=extended_editor.review(s,types.SimpleNamespace(raw=lambda _:t))
                if decision.get('suggestion')!=t:reasons.add(decision['status'])
        # Only R56 proposals are eligible for its preview. The independent
        # reviewers are evidence for inspecting other outputs, never overrides.
        c=order_input(p,genre) if not reasons else None
        record=dict(reasons=sorted(reasons))
        # A disagreement can be shown for explicit review, never applied.
        # Keep hard fact/scope changes out of the review controls as well.
        if approved and not path and len(s)<=180 and not re.search(r'[\r\n]',s+t):
            from clre import style_core
            record['reviewable']=(engine.stable54(s,t) and re.findall(engine.facts,s)==re.findall(engine.facts,t)
                and style_core.MARKERS.findall(s)==style_core.MARKERS.findall(t)
                and style_core.scope_trace(s)==style_core.scope_trace(t)
                and re.findall(r'(?<!\S)안 |[a-zA-Z0-9]+',s)==re.findall(r'(?<!\S)안 |[a-zA-Z0-9]+',t))
        if c:
            c['remaining']=c['signals']
            c.update(output=p,edits=[dict(start=lo,end=hi,source=s,target=t)] if s!=t else [])
            c['recheck25']=recheck25.compare(text,phrases,c,required)
            x,tier,_=order28.assess(text,base,c)
            record.update(order=order28.score(x,order28.model()),tier=tier)
            # Keep the native verdict. Only consider a smaller span when
            # the document checks show no new flow, repetition or phrase issues.
            if approved and n==end and tier==0 and all(v>=0 for v in x[5:10]):
                span=style_span(text,lines,n,t,genre,path)
                if span:style_spans[len(checks)]=span
            used+=1
        checks.append(record)
    prompts=[dict(n=e['sentence'],kind='question',reason=e['label']+' · ‘'+e['phrase']+'’',text=e['question'])
             for e in phrases['items'] if not e['evidence']] if genre=='resume' else []
    from clre.document_editor import protected_spans
    protected,unbalanced=protected_spans(text)
    for n,m in enumerate(lines,1):
        if (not unbalanced and len(m[0])<=180 and not extended_editor.PROTECTED.search(m[0])
            and not any(a<m.end() and m.start()<b for a,b in protected)
            and not any(word in m[0] for word in required)):
            warning=polarity_question(m[0],m.start())
            if warning:prompts.append(dict(n=n,kind='polarity',**warning))
    return dict(models={'order28':dict(document=used)},checks=checks,styleSpans=style_spans,prompts=prompts)

def combine(text,required,genre,preview,suggestions):
    # Native edits keep their original priority. Only align unchanged sentences
    # and let the bundled editorial lattice pick non-overlapping alternatives.
    from clre import unified_editorial as editorial
    lines=list(re.finditer(engine.line,text))
    unchanged=engine.align(lines,preview)
    choices=[]
    for index,n,target,span in suggestions:
        matched=unchanged.get(n-1)
        if not matched:continue
        if span:
            offset=matched.start()-lines[n-1].start()
            start,end=span['start']+offset,span['end']+offset
            if preview[start:end]!=span['original']:continue
            choices.append(dict(start=start,end=end,original=span['original'],
                replacement=span['replacement'],rule=str(index),priority=2))
        else:
            choices.append(dict(start=matched.start(),end=matched.end(),original=matched[0],
                replacement=target,rule=str(index),priority=1))
    choices.sort(key=lambda e:-e['priority'])
    selected,_=editorial.lattice(preview,choices,editorial.load_ranker(),genre,required)
    def checked(parts):
        merged,_=editorial.compose(preview,parts)
        if (len(merged)>1000 or not engine.stable54(text,merged)
            or any(text.count(k)!=merged.count(k) for k in required)
            or not editorial.context_audit(text,merged)['passed']
            or engine.verify(text,merged)['state']!='pass'
            or not surface_evidence(preview,merged,parts,required)):return None
        return merged
    merged=checked(selected) if selected else preview
    if merged is None:
        # Preserve earlier verified phrases when another sentence fails
        # the joint checks. Unverified alternatives always go last.
        kept=[]
        merged=preview
        for e in selected:
            attempt=checked(kept+[e])
            if attempt is not None:
                merged=attempt
                kept.append(e)
        selected=kept
    return dict(text=merged,ids=[int(e['rule']) for e in selected])

def network_job(job,text,required,genre,*config):
    import torch
    rows=[m[0] for m in re.finditer(engine.line,text)]
    with torch.inference_mode():
        if job=='net:edit':return edit_jobs(rows,*config)
        if job=='net:templates':return templates(text,required,genre,rows)
        if job=='net:context':return context_jobs(text,required,genre,rows)
        if job=='net:scores':return score_pairs(*config,genre)
        if job=='net:meaning':return meaning(*config)
        if job=='net:verify':return verify_pairs(text,required,genre,*config)
        if job=='net:combine':return combine(text,required,genre,*config)
        if job=='net:editor':return editor_preview(text,required,*config)
        if job=='net:paragraphs':return paragraph_plan(text,required,genre,*config)
    raise ValueError('unknown neural job')
`;

// rank48 can start with structure47's verified text. Those edits survive in
// rank56.preview, but previewIds contains only additions to that starting text.
// Replay both strings exactly. Never infer an edit by searching for a repeated
// phrase, or import a previous draft that the ranker subsequently rolled back.
function retainedPrior(a,chars,spans,rows){
  const ids=new Set();
  let prior='',preview='',cursor=0,through=0;
  const selected=new Map(a.previewIds.map(id=>[a.options[id].n,a.options[id]]));
  for(const row of a.rows){
    const {n}=row,[lo,hi]=spans[n-1];
    const gap=chars.slice(cursor,lo).join('');
    let source=chars.slice(lo,hi).join('');
    prior+=gap;
    if(row.stage==='prior' && row.previous && !row.locked && n>through && !selected.has(n)){
      const matches=row.ids.filter(id=>{
        const o=a.options[id];
        return o.n===n && (o.end??n)===n && o.target && a.prior.startsWith(o.target,prior.length);
      });
      if(matches.length!==1)return new Set();
      const [id]=matches, o=a.options[id];
      const candidate=rows[n-1].candidates.find(c=>c.nativeIds.includes(id));
      if(o.state==='pass' && o.local?.state==='pass' && o.document?.state==='pass' &&
          candidate?.state==='alternative' && candidate.sources.some(source=>source!=='rank56') &&
          !candidate.evidence.reasons.length &&
          equivalentStyle(candidate.evidence.labels))ids.add(id);
      source=o.target;
    }
    prior+=source;
    if(n>through){
      const option=selected.get(n);
      preview+=gap+(option?.target??source);
      through=option?.end??n;
    }
    cursor=hi;
  }
  const tail=chars.slice(cursor).join('');
  return prior+tail===a.prior && preview+tail===a.preview ? ids : new Set();
}

// Join by sentence span AND proposed text, never by the sentence text alone.
// The authoritative R56 preview/selected IDs and all native holds are immutable.
export async function integrate(native, stages, extra, workers, input, core) {
  const {audit56:a, retry40, review45} = native;
  const rows = a.rows.map((r,i) => ({n:i+1,stage:r.stage,locked:r.locked,candidates:[]}));
  const groups = new Map();
  function add(n, end, t, source, raw=false, id=null, patch=null) {
    if (!rows[n-1] || !rows[end-1] || end<n || !t?.trim()) throw Error('R56 후보 범위 오류');
    if (n===end && a.rows[n-1].text===t) return;
    const key=JSON.stringify([n,end,t]);
    if (!groups.has(key)) groups.set(key,{n,end,target:t,sources:[],raw:[],nativeIds:[]});
    const item=groups.get(key);
    if (patch) item.patch=patch;
    if (id!==null) item.nativeIds.push(id);
    const labels=raw ? item.raw : item.sources;
    if (!labels.includes(source)) labels.push(source);
    return item;
  }
  a.options.forEach((o,i)=>add(o.n,o.end??o.n,o.target,'rank56',false,i));
  for (const row of stages.generation39) for (const o of row.options) add(row.number,row.number,o.target,'decoder39');
  for (const o of retry40.extra) add(o.number,o.number,o.target,'decoder40');
  for (const o of review45.rows) add(o.start,o.end,o.target,'review45');
  for (const o of stages.structure47) if (o.origin==='original') add(o.start,o.end,o.target,'decoder47');
  const paths=new Map();
  for (const {value} of extra) for (const [n,t,name,raw,path] of value.proposals) {
    const item=add(n,n,t,name,raw);
    if (item && path && !raw) paths.set(item,path);
  }

  const chars=[...input[0]], spans=stages.spans;
  if (spans.length!==rows.length || spans.some(([lo,hi],i)=>chars.slice(lo,hi).join('')!==a.rows[i].text))
    throw Error('R56 문장 정렬 오류');
  for (const {value} of extra) for (const patch of value.patches||[]) {
    const {n,start,end,original,replacement,rule}=patch;
    const [lo,hi]=spans[n-1];
    if (start<lo || end>hi || start>=end || chars.slice(start,end).join('')!==original)
      throw Error('R56 표기 후보 범위 오류');
    const target=chars.slice(lo,start).join('')+replacement+chars.slice(end,hi).join('');
    add(n,n,target,rule,false,null,patch);
  }
  const items=[...groups.values()];
  // Keep the original as a real baseline for the comparison networks even
  // when not a single decoder produces an alternative.
  const pairs=items.map(({n,end,target}) =>
    [chars.slice(spans[n-1][0],spans[end-1][1]).join(''),target]);
  const baseline=a.rows.map(r=>[r.text,r.text]);
  const comparisons=[...pairs,...baseline];
  const semanticPairs=[...comparisons],reverseIndex=new Map();
  for (const [i,item] of items.entries()) if (paths.has(item)||item.patch) {
    reverseIndex.set(i,semanticPairs.length);
    semanticPairs.push([item.target,pairs[i][0]]);
  }
  const checks=items.map(o=>[o.n,o.end,o.target,
    Boolean(o.nativeIds.length || o.sources.includes('unified_editorial') || paths.has(o)),o.patch,paths.get(o)]);
  checks.push([1,1,a.rows[0].text,true,null,null]);
  const jobs=[['context'],['scores',comparisons],['meaning',semanticPairs],['verify',checks]];
  const reports=await Promise.all(jobs.map(([name,...config],i) =>
    workers[i].send(['net:'+name,...input,false,...config])));
  const [context,scores,meaning,verification]=reports.map(r=>r.value);
  const models=Object.assign({},...[...extra,...reports].map(r=>r.value.models));
  for (const [name,calls] of Object.entries(stages.decodes))
    models[name].document=(models[name].document||0)+calls;
  for (const [i,row] of rows.entries()) {
    row.context=context.context[i];
    row.baseline={scores:scores.scores[items.length+i],labels:meaning.labels[items.length+i]};
  }
  const pending=[];
  const verified=new Map();
  const questions=[...verification.prompts];
  let selected=0, held=0, stylePassed=0;
  for (const [i,o] of items.entries()) {
    const chosen=o.nativeIds.some(id=>a.previewIds.includes(id));
    const blocked=o.end!==o.n || a.rows[o.n-1].changed || rows[o.n-1].locked ||
      ['held','protected'].includes(rows[o.n-1].stage);
    const evidence={scores:scores.scores[i],labels:meaning.labels[i],...verification.checks[i]};
    if (reverseIndex.has(i)) {
      evidence.reverseLabels=meaning.labels[reverseIndex.get(i)];
      if (paths.has(o) && (!equivalentStyle(evidence.labels) || !equivalentStyle(evidence.reverseLabels)))
        evidence.reasons.push('meaning');
    }
    // Keep the original votes and warnings in the audit. On very short
    // inputs, an independently verified orthographic edit can stand on its
    // own. A gap outside the standard grammar needs both gap decoders.
    if (o.patch) {
      evidence.alerts=meaning.alerts[i];
      if (o.patch.rule==='spacing_su_edge' && (evidence.shortForm!=='gap' ||
          !['gap_42_v29','gap_73_v29'].every(name=>o.sources.includes(name))))
        evidence.reasons.push('gap');
      const agreed=evidence.window ? windowAgreement(evidence,rows[o.n-1].baseline.scores)
        : surfaceAgreement(evidence)||evidence.shortForm;
      if (!agreed) evidence.reasons.push('meaning');
      if (rows[o.n-1].locked) evidence.reasons.push('protected');
      if (o.nativeIds.length && !o.nativeIds.some(k=>a.options[k].state==='pass'))
        evidence.reasons.push('native');
      // Ask only about a regenerated, source-bound style frame. Never
      // expose raw decoder text, protected spans or native vetoes.
      const {rule,start,end,original,replacement}=o.patch;
      if (['frame_nominal','frame_contracted'].includes(rule) &&
          evidence.window===rule && !input[1].some(term=>a.rows[o.n-1].text.includes(term)) &&
          !o.nativeIds.length && evidence.reasons.length===1 && evidence.reasons[0]==='meaning' &&
          Math.min(evidence.scores.r54,evidence.scores.r55)>=.8 &&
          Object.entries(evidence.scores.preference).every(([k,v])=>v>rows[o.n-1].baseline.scores.preference[k])) {
        questions.push({n:o.n,kind:'style_review',reason:'문체 후보의 의미 판정이 일치하지 않아 원문을 유지했어요.',
          choice:{rule,start,end,original,replacement,sentence:a.rows[o.n-1].text}});
      }
    }
    const state=chosen ? 'selected' : o.nativeIds.length ?
      (o.nativeIds.every(id=>a.options[id].state==='held')?'held':'alternative') :
      o.patch ? (evidence.reasons.length?'held':'pass') :
      (blocked || !o.sources.length || evidence.reasons.length || evidence.tier!==0 ||
       Math.min(evidence.scores.r54,evidence.scores.r55)<0.8 ||
       Object.values(evidence.labels).includes('changed')) ? 'held' : 'inspect';
    if (chosen) selected++;
    if (state==='held') held++;
    if (state==='inspect') {
      const span=verification.styleSpans[i];
      if (span && (paths.has(o) || o.sources.includes('unified_editorial')) &&
          styleBenefit(span,evidence,rows[o.n-1].baseline.scores)) verified.set(i,span);
      pending.push([i,o.n,o.target,verified.get(i)]);
    }
    // Suppress raw and unsafe output in the report, even with --full.
    rows[o.n-1].candidates.push({...o,id:i,target:state==='held'?undefined:o.target,
      surface:o.patch?.edit_type,patch:state==='held'?undefined:o.patch,state,evidence});
  }
  const review=pending.length ?
    (await workers[0].send(['net:combine',...input,false,a.preview,pending])).value : {text:a.preview,ids:[]};
  for (const row of rows) for (const candidate of row.candidates) {
    if (candidate.state!=='inspect') continue;
    if (!review.ids.includes(candidate.id)) {
      candidate.state='held';
      candidate.evidence.reasons.push('joint_check');
      delete candidate.target;
      held++;
      continue;
    }
    // The native audit and the joint review remain available for comparison.
    // Only a separately verified phrase can become a selectable style edit.
    const span=verified.get(candidate.id);
    if (span) {
      candidate.state='pass';
      candidate.styleSpan=span;
      stylePassed++;
    }
  }
  const active=Object.values(models).filter(m=>m.document>0).length;
  const checked=Object.values(models).filter(m=>!m.document && m.check>0).length;
  const overlap=Math.max(0,Math.min(core.end,...extra.map(r=>r.end))-Math.max(core.start,...extra.map(r=>r.start)))/1e6;
  const prior=retainedPrior(a,chars,spans,rows);
  const editor=await editorPlan(a,rows,chars,spans,async edits=>
    (await workers[0].send(['net:editor',...input,false,edits])).value,prior);
  if (rows.length) {
    const locks=rows.filter(r=>r.locked).map(r=>r.n);
    for (const prompt of questions) if (prompt.choice) locks.push(prompt.n);
    const signals=a.rows.map(r=>r.issues);
    const vetoes=a.options.filter(o=>o.state!=='pass').map(o=>[o.n,o.end??o.n,o.target]);
    const plan=(await workers[0].send(['net:paragraphs',...input,false,editor.edits,locks,signals,vetoes])).value;
    if(plan) editor.rewrite=plan;
    // A decoder draft is not a correction. Reuse the verified baseline and
    // ask for a wider paragraph search without another rank56 or usage call.
    const count=approvedEdits(plan,editor.edits.length);
    if(count<5 && items.length && rows.length>1){
      const reserved=new Set(locks);
      for(const id of [...a.previewIds,...a.alternativeIds]){
        const option=a.options[id];
        if(option?.state==='review')
          for(let n=option.n;n<=(option.end??option.n);n++)reserved.add(n);
      }
      const excluded=[...vetoes];
      for(const row of rows)for(const c of row.candidates)if(c.state==='held')
        excluded.push([c.n,c.end,items[c.id].target]);
      const wider=(await workers[0].send(['net:paragraphs',...input,false,
        editor.edits,[...reserved],signals,excluded,true])).value;
      if(approvedEdits(wider,editor.edits.length)>count)editor.rewrite=wider;
    }
  }
  // Only selected native review options (including the engine's separate
  // alternative) can be offered. Never surface a raw decoder or a held ID.
  const plans=editor.rewrite?[editor.rewrite,...(editor.rewrite.alternatives||[])]:[];
  const occupied=[...editor.edits,...plans.flatMap(p=>p.edits)];
  for(const id of new Set([...a.previewIds,...a.alternativeIds])){
    const option=a.options[id];
    if(option?.state!=='review')continue;
    const {n,end:last=n,target}=option;
    const row=rows[n-1], item=row.candidates.find(c=>c.nativeIds.includes(id));
    if(!item?.evidence.reviewable || rows.slice(n-1,last).some(r=>r.locked) ||
       occupied.some(e=>e.n<=last && e.last>=n) ||
       questions.some(q=>q.choice && q.n<=last && (q.choice.last??q.n)>=n))continue;
    const start=spans[n-1][0],end=spans[last-1][1],sentence=chars.slice(start,end).join('');
    if(sentence===target || !sentence.startsWith(a.rows[n-1].text) || !sentence.endsWith(a.rows[last-1].text) ||
       input[1].some(term=>sentence.includes(term)))continue;
    const index=editor.notes.findIndex(note=>note.n===n && note.text===target && !note.kind);
    if(index>=0)editor.notes.splice(index,1);
    questions.push({n,last,id,kind:'rank56_review',reason:option.kind+' · 의미 검증이 일치하지 않아 원문을 유지했어요.',
      text:target,choice:{rule:'rank56_review',id,last,start,end,original:sentence,replacement:target,sentence}});
  }
  // One author decision per sentence. Never overlap a confirmed edit.
  const prompted=new Set();
  for (const prompt of questions.sort((a,b)=>a.n-b.n)) {
    if (prompt.choice && prompted.has(prompt.n))continue;
    if (prompt.choice)prompted.add(prompt.n);
    if (rows[prompt.n-1]?.locked===false && !editor.edits.some(e=>e.n<=prompt.n && e.last>=prompt.n))
      editor.notes.push(prompt);
  }
  return {counts:{networks:Object.keys(models).length,document:active,checkOnly:checked,
      skipped:Object.keys(models).length-active-checked,candidates:items.length,selected,held,
      inspect:review.ids.length-stylePassed,stylePassed,concurrentMs:overlap},
    preview:a.preview,previewIds:a.previewIds,reviewPreview:review.text,reviewIds:review.ids,
    editor,models,rows,adjacent:context.pairs,cadence:context.cadence};
}

function approvedEdits(plan,basic){
  if(plan?.status!=='pass' || plan.composition_check)return basic;
  return basic+plan.edits.filter(e=>!('id' in e) && e.rule!=='decoder42_pause' && e.state==='pass').length;
}
