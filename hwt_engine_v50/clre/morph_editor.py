"""Character + jamo + surface pattern embeddings; not POS tagging."""
from pathlib import Path
from dataclasses import dataclass
import json,re
import torch
from torch import nn
from torch.nn.utils.rnn import pack_padded_sequence,pad_packed_sequence
from .neural_editor import ROOT,MAX_LENGTH,KEEP,align,emit
from .neural_grammar import decompose,legal_paths
MODEL_DIR=ROOT/'models/morph_editor_v22'
HINTS=('에 대한','한 이후에',' 진행','할 예정입니다','하겠습니다','했습니다','을','를')
SIZES=(20,22,29,len(HINTS)+1)
def features(text,vocab):
    hints=[0]*len(text)
    for i,term in enumerate(HINTS,1):
        for m in re.finditer(re.escape(term),text):
            for j in range(m.start(),m.end()):
                if not hints[j]: hints[j]=i
    return [[vocab.get(c,1),*(tuple(x+1 for x in p) if (p:=decompose(c)) else (0,0,0)),h] for c,h in zip(text,hints)]
class MorphNetwork(nn.Module):
    def __init__(self,vocab_size,actions,mode='fusion'):
        super().__init__(); self.mode=mode
        self.embedding=nn.Embedding(vocab_size,32,padding_idx=0)
        n={'character':0,'jamo':3,'fusion':4}[mode]
        self.extra=nn.ModuleList(nn.Embedding(s,8,padding_idx=0) for s in SIZES[:n])
        self.encoder=nn.GRU(32+8*n,48,batch_first=True,bidirectional=True)
        self.decoder=nn.Sequential(nn.Linear(96,48),nn.Tanh(),nn.Linear(48,actions))
    def forward(self,x,lengths):
        e=torch.cat([self.embedding(x[:,:,0])]+[m(x[:,:,i+1]) for i,m in enumerate(self.extra)],dim=-1)
        p=pack_padded_sequence(e,lengths.cpu(),batch_first=True,enforce_sorted=False)
        p,_=self.encoder(p); e,_=pad_packed_sequence(p,batch_first=True,total_length=x.shape[1]); return self.decoder(e)
def batch(rows,vocab,labels):
    lengths=torch.tensor([len(r['source']) for r in rows]); x=torch.zeros((len(rows),int(lengths.max()),5),dtype=torch.long); y=torch.full(x.shape[:2],-100,dtype=torch.long)
    for i,r in enumerate(rows):
        n=len(r['source']); x[i,:n]=torch.tensor(features(r['source'],vocab)); y[i,:n]=torch.tensor([labels[a] for a in align(r['source'],r['reference'])])
    return x,lengths,y
def check(text):
    if not isinstance(text,str) or not text.strip() or len(text)>MAX_LENGTH or '\n' in text or '\r' in text: raise ValueError('single-line text of 1–180 characters required')
@dataclass
class MorphEditor:
    model:MorphNetwork
    vocab:dict
    actions:list
    @classmethod
    def load(cls,directory=MODEL_DIR):
        d=Path(directory); meta=json.loads((d/'metadata.json').read_text(encoding='utf-8')); model=MorphNetwork(len(meta['vocab'])+2,len(meta['actions']),meta['mode']); model.load_state_dict(torch.load(d/'weights.pt',map_location='cpu',weights_only=True)); model.eval(); return cls(model,meta['vocab'],meta['actions'])
    @torch.inference_mode()
    def logits(self,text):
        check(text); return self.model(torch.tensor([features(text,self.vocab)]),torch.tensor([len(text)]))[0]
    def raw(self,text):
        return emit(text,[self.actions[i] for i in self.logits(text).argmax(-1).tolist()])
    def generate(self,text):
        check(text); paths=legal_paths(text); labels={a:i for i,a in enumerate(self.actions)}
        if len(paths)==1: return {'candidate':text,'rule':'copy','path_count':1,'model_scored':False,'grammar_backend':'morph_feature_path_decoder'}
        lp=self.logits(text).log_softmax(-1); scores=[]
        for rule,candidate in paths:
            acts=align(text,candidate)
            if any(a not in labels for a in acts): continue
            score=sum(float(torch.logsumexp(lp[i,[labels['EMIT:을'],labels['EMIT:를']]],0)) if rule=='nominal_object' and a in ('EMIT:을','EMIT:를') else float(lp[i,labels[a]]) for i,a in enumerate(acts))
            scores.append((score,rule,candidate))
        score,rule,candidate=max(scores,key=lambda r:r[0]); return {'candidate':candidate,'rule':rule,'path_count':len(scores),'model_scored':True,'grammar_backend':'morph_feature_path_decoder','path_log_score':score}
