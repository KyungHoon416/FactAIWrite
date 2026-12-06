"""Experimental expanded character emissions for Korean copyediting."""
from dataclasses import dataclass
from pathlib import Path
import json
import torch
from .neural_editor import ROOT,emit
from .morph_editor import MorphNetwork,features,check
from .unified import VERSION,verify
from .reconstruction import PROTECTED,RISK
from .discourse import analyze
from .quality import audit
from .semantic import signature
from .structural_semantic import structural_compare
MODEL_DIR=ROOT/'models/extended_42_v28'
RULES=(('spelling_dwae','되요.','돼요.'),('spelling_dwaet','됬습니다.','됐습니다.'),('spelling_myeochil','몇일 ','며칠 '),('spacing_su','할수 있습니다.','할 수 있습니다.'),('spelling_ge','할께요.','할게요.'),('spacing_hu','확인후 ','확인 후 '))
def orthographic_paths(text):
    paths=[]
    for name,old,new in RULES:
        if text.count(old)!=1: continue
        i=text.index(old)
        if old.endswith('.') and i+len(old)!=len(text): continue
        if name=='spelling_myeochil' and i and not text[i-1].isspace(): continue
        paths.append((name,text[:i]+new+text[i+len(old):]))
    return paths
@dataclass
class ExtendedEditor:
    model:MorphNetwork
    vocab:dict
    actions:list
    @classmethod
    def load(cls,directory=MODEL_DIR):
        d=Path(directory); meta=json.loads((d/'metadata.json').read_text(encoding='utf-8'))
        m=MorphNetwork(len(meta['vocab'])+2,len(meta['actions']),'jamo')
        m.load_state_dict(torch.load(d/'weights.pt',map_location='cpu',weights_only=True)); m.eval()
        return cls(m,meta['vocab'],meta['actions'])
    @torch.inference_mode()
    def generate(self,text):
        check(text)
        lp=self.model(torch.tensor([features(text,self.vocab)]),torch.tensor([len(text)]))[0]
        actions=[self.actions[i] for i in lp.argmax(-1).tolist()]
        return {'candidate':emit(text,actions),'actions':actions}
    def raw(self,text): return self.generate(text)['candidate']
def review(text,editor=None):
    check(text); units,_=analyze(text)
    if len(units)!=1 or units[0].text!=text: raise ValueError('one sentence without surrounding whitespace required')
    out={'version':VERSION,'original':text,'output':text,'suggestion':None,'applied':False,'semantic_equivalence_verified':False,'external_api_calls':0,'model_called':False}
    if units[0].protected or PROTECTED.search(text) or RISK.search(text): return {**out,'status':'protected'}
    candidate=(editor if editor is not None else ExtendedEditor.load()).raw(text); out['model_called']=True
    if candidate==text: return {**out,'status':'unchanged'}
    if not candidate.strip() or not audit(text,candidate)['passed'] or signature(text)!=signature(candidate): return {**out,'status':'blocked','reason':'surface_invariants'}
    structural=structural_compare(text,candidate)
    if structural['status']=='structural_warning': return {**out,'status':'blocked','reason':'structural_warning'}
    evidence=verify(text,candidate)
    rules=[name for name,t in orthographic_paths(text) if t==candidate]
    if evidence['accepted'] or (len(rules)==1 and evidence['status']!='mismatch'):
        return {**out,'status':'review_required','suggestion':candidate,'evidence':{'legacy':evidence,'orthographic_rule':rules[0] if rules else None}}
    return {**out,'status':'unverified','reason':evidence['rule']}
