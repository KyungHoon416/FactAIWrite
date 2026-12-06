"""Small local pairwise editorial preference ranker, not a text generator.
The ranker never overrides the conservative symbolic validation gate.
"""
import json, math, random, re
from dataclasses import dataclass
from pathlib import Path
from .semantic import compare_semantics, reconstruct_semantic, signature
from .discourse import analyze

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / 'models' / 'editorial_ranker.json'
FEATURES = ('relative_length','word_ratio','greeting_comma','greeting_period',
            'direct_predicate','research_attribution','unchanged')

def features(source, candidate):
    """Bounded editing features, not authorship features or detector scores."""
    greeting = r'^(?:안녕하세요|안녕하십니까|반갑습니다)'
    return [min(2.,len(candidate)/max(1,len(source))),
            min(2.,len(candidate.split())/max(1,len(source.split()))),
            float(bool(re.match(greeting+r', ',candidate))),
            float(bool(re.match(greeting+r'\. ',candidate))),
            float(not bool(re.search(r'[을를] 진행(?:하겠습니다|할 예정입니다|할 계획입니다)\.$',candidate))),
            float(bool(re.match(r'본 (?:연구|조사|분석)의 결과는 ',candidate))),
            float(source==candidate)]

def sigmoid(x):
    return 1/(1+math.exp(-max(-60,min(60,x))))

@dataclass
class Ranker:
    w: list
    b: list
    v: list

    @classmethod
    def init(cls,seed=42,hidden=8):
        rng=random.Random(seed)
        return cls([[rng.uniform(-.15,.15) for _ in FEATURES] for _ in range(hidden)],
                   [0.]*hidden,[rng.uniform(-.15,.15) for _ in range(hidden)])

    def forward(self,x):
        h=[math.tanh(sum(a*z for a,z in zip(row,x))+bias) for row,bias in zip(self.w,self.b)]
        return sum(a*z for a,z in zip(self.v,h)),h

    def score(self,source,candidate): return self.forward(features(source,candidate))[0]

    def step(self,source,preferred,other,lr=.035,l2=.001):
        x,y=features(source,preferred),features(source,other)
        a,h=self.forward(x); b,k=self.forward(y)
        d=sigmoid(a-b)-1
        for i in range(len(self.v)):
            old=self.v[i]
            self.v[i]-=lr*(d*(h[i]-k[i])+l2*old)
            gh=d*old*(1-h[i]**2); gk=-d*old*(1-k[i]**2)
            self.b[i]-=lr*(gh+gk)
            for j in range(len(FEATURES)):
                self.w[i][j]-=lr*(gh*x[j]+gk*y[j]+l2*self.w[i][j])
        return math.log1p(math.exp(max(-60,min(60,b-a))))

    def save(self,path=MODEL):
        path=Path(path); path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(json.dumps({'schema':1,'features':list(FEATURES),'w':self.w,'b':self.b,'v':self.v},indent=2),encoding='utf-8')

    @classmethod
    def load(cls,path=MODEL):
        d=json.loads(Path(path).read_text(encoding='utf-8'))
        if d['schema']!=1 or d['features']!=list(FEATURES): raise ValueError('model schema mismatch')
        w,b,v=d['w'],d['b'],d['v']
        if not (1<=len(w)<=64 and len(w)==len(b)==len(v) and all(len(row)==len(FEATURES) for row in w)):
            raise ValueError('invalid model dimensions')
        if not all(isinstance(x,(int,float)) and math.isfinite(x) for x in [*b,*v,*(x for row in w for x in row)]):
            raise ValueError('invalid model values')
        return cls(w,b,v)

def read_rows(path):
    return [json.loads(line) for line in Path(path).read_text(encoding='utf-8').splitlines() if line.strip()]

def eligible(rows):
    kept=[]; rejected=[]; seen=set()
    for row in rows:
        s,p=row['original'],row['preferred']; other=row.get('other',s)
        key=(s,p,other)
        if key in seen: continue
        seen.add(key)
        a,b=compare_semantics(s,p),compare_semantics(s,other)
        if p==other or not a.accepted or not b.accepted or features(s,p)==features(s,other):
            rejected.append({'original':s,'preferred':p,'preferred_status':a.status,'other_status':b.status,'feature_tie':features(s,p)==features(s,other)})
        else: kept.append((s,p,other))
    return kept,rejected

def metrics(model,pairs):
    margins=[model.score(s,p)-model.score(s,o) for s,p,o in pairs]
    return {'count':len(margins),'correct':sum(x>1e-9 for x in margins),'ties':sum(abs(x)<=1e-9 for x in margins),
            'loss':sum(math.log1p(math.exp(max(-60,min(60,-x)))) for x in margins)/len(margins) if margins else None}

def train(user_path=ROOT/'data/preferences.jsonl', editorial_path=ROOT/'data/editorial_train.jsonl', holdout_path=ROOT/'data/editorial_holdout.jsonl', *, epochs=250, seed=42, output=MODEL):
    user,urej=eligible(read_rows(user_path)); editorial,erej=eligible(read_rows(editorial_path)); holdout,hrej=eligible(read_rows(holdout_path))
    pairs=list(dict.fromkeys(user+editorial))
    # Prevent exact-source leakage; shared construction families are intentionally disclosed.
    if {s for s,_,_ in pairs}&{s for s,_,_ in holdout}: raise ValueError('source leakage between training and holdout')
    if not pairs: raise ValueError('no eligible training pairs')
    model=Ranker.init(seed); rng=random.Random(seed)
    before={'train':metrics(model,pairs),'holdout':metrics(model,holdout)}
    for _ in range(epochs):
        order=list(pairs); rng.shuffle(order)
        for s,p,o in order: model.step(s,p,o)
    model.save(output)
    return {'seed':seed,'epochs':epochs,'parameters':len(model.v)*(len(FEATURES)+2),'user_eligible':len(user),'user_excluded':urej,
            'editorial_eligible':len(editorial),'editorial_excluded':erej,'holdout_excluded':hrej,
            'before':before,'after':{'train':metrics(model,pairs),'holdout':metrics(model,holdout)},
            'holdout_provenance':'developer-authored examples; shared grammar families; not independent human evaluation'}

def reconstruct_neural(text,context='neutral',profile=None,genre='auto',*,model=None):
    model=Ranker.load() if model is None else model
    base=reconstruct_semantic(text,context,profile,genre)
    units,_=analyze(text); parts=[]; edits=[]; reports=[]; cursor=0
    for u,report in zip(units,base['units']):
        s=u.text
        ranked=[]
        for c in report['candidates']:
            candidate=c['candidate']; evidence=compare_semantics(s,candidate,genre=genre)
            allowed=evidence.accepted and (not u.protected or candidate==s)
            ranked.append({**c,'accepted':allowed,'editorial_score':model.score(s,candidate) if allowed else None})
        # Original wins a tie; ranker cannot generate or unlock new text.
        valid=[c for c in ranked if c['accepted']]
        chosen=max(valid,key=lambda c:(c['editorial_score'],c['candidate']==s))
        out=chosen['candidate']
        if out!=s:
            parts.extend((text[cursor:u.start],out)); cursor=u.end
            edits.append({'start':u.start,'end':u.end,'original':s,'output':out,'evidence':compare_semantics(s,out,genre=genre).to_dict()})
        reports.append({**report,'selected':out,'candidates':ranked})
    parts.append(text[cursor:]); output=''.join(parts)
    rollback=signature(text)!=signature(output)
    if rollback: output=text; edits=[]
    return {**base,'version':'0.8','output':output,'edits':edits,'units':reports,'rolled_back':rollback,
            'surface_invariants_preserved':signature(text)==signature(output),'backend':'symbolic_gate_local_mlp',
            'score_meaning':'relative editorial preference; not probability or independent quality measurement'}
