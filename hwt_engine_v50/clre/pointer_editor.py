"""Local autoregressive span pointer-generator for editorial research."""
from dataclasses import dataclass
from pathlib import Path
import json,re,torch
from torch import nn
from torch.nn.utils.rnn import pack_padded_sequence,pad_packed_sequence
from .neural_editor import ROOT
from .morph_editor import check
from .extended_editor import review as single_review
from .unified import VERSION
from .discourse import analyze
from .reconstruction import PROTECTED,RISK
from .quality import audit
from .semantic import signature
MODEL_DIR=ROOT/'models/pointer_42_v30'
PAD,UNK,BOS,EOS=0,1,2,3
SPECIAL=['<PAD>','<UNK>','<BOS>','<EOS>']
PAT=re.compile(r'\s+|[가-힣]+|[A-Za-z]+|[0-9]+|[^\s]')
SUFFIXES=sorted(set('하겠습니다 했습니다 합니다 했으며 하며 했고 하고 하면 하였습니다 하도록 하게 입니다 였습니다 되었습니다 되요 돼요 됬습니다 됐습니다 할께요 할게요 할수 한후 확인후 이후에도 이후에 에게 에서 으로 부터 까지 에 을 를 은 는 이 가 의 과 와 로 도 만'.split()),key=lambda t:(-len(t),t))
def tokenize(s):
    out=[]
    for t in PAT.findall(s):
        suffix=next((x for x in SUFFIXES if t.endswith(x) and len(t)-len(x)>=2 and re.fullmatch('[가-힣]+',t)),None)
        out.extend([t[:-len(suffix)],suffix] if suffix else [t])
    assert ''.join(out)==s
    return out

def extended_ids(tokens,vocab):
    ids=[]; oov=[]
    for t in tokens:
        if t in vocab: ids.append(vocab[t])
        else:
            if t not in oov: oov.append(t)
            ids.append(len(vocab)+oov.index(t))
    return ids,oov

def batch(rows,vocab):
    src=[tokenize(r['source']) for r in rows]; tgt=[tokenize(r['reference']) for r in rows]
    ns=torch.tensor([len(s) for s in src]); S=int(ns.max()); T=max(len(t) for t in tgt)+1; B=len(rows)
    x=torch.zeros(B,S,dtype=torch.long); ids=x.clone(); prev=torch.zeros(B,T,dtype=torch.long); y=torch.full((B,T),-100,dtype=torch.long); oovs=[]
    for i,(s,t) in enumerate(zip(src,tgt)):
        si,oov=extended_ids(s,vocab); oovs.append(oov); x[i,:len(s)]=torch.tensor([vocab.get(v,UNK) for v in s]); ids[i,:len(s)]=torch.tensor(si)
        ti=[vocab[v] if v in vocab else len(vocab)+oov.index(v) if v in oov else UNK for v in t]+[EOS]
        if UNK in ti: raise ValueError('uncopyable target token')
        y[i,:len(ti)]=torch.tensor(ti); prev[i,:len(ti)]=torch.tensor([BOS]+[v if v<len(vocab) else UNK for v in ti[:-1]])
    return x,ids,ns,prev,y,max(map(len,oovs),default=0)

class PointerNetwork(nn.Module):
    def __init__(self,vocab_size,embedding=48,hidden=48):
        super().__init__(); self.vocab_size=vocab_size
        self.embedding=nn.Embedding(vocab_size,embedding,padding_idx=PAD)
        self.encoder=nn.GRU(embedding,hidden,bidirectional=True,batch_first=True)
        self.init=nn.Linear(hidden*2,hidden*2); self.decoder=nn.GRU(embedding,hidden*2,batch_first=True)
        self.query=nn.Linear(hidden*2,hidden*2,bias=False); self.key=nn.Linear(hidden*2,hidden*2,bias=False)
        self.out=nn.Linear(hidden*4,vocab_size); self.gate=nn.Linear(hidden*4+embedding,1)
    def encode(self,x,lengths):
        p=pack_padded_sequence(self.embedding(x),lengths.cpu(),batch_first=True,enforce_sorted=False)
        p,h=self.encoder(p); henc,_=pad_packed_sequence(p,batch_first=True,total_length=x.shape[1]); init=self.init(torch.cat([h[0],h[1]],-1)).tanh().unsqueeze(0)
        mask=torch.arange(x.shape[1],device=x.device)[None,:]<lengths.to(x.device)[:,None]
        return henc,init,mask
    def decode(self,prev,state,enc,mask,src_ids,extra):
        e=self.embedding(prev); dec,state=self.decoder(e,state)
        scores=self.query(dec)@self.key(enc).transpose(1,2)/(enc.shape[-1]**.5)
        attn=scores.masked_fill(~mask[:,None,:],float('-inf')).softmax(-1)
        ctx=attn@enc; z=torch.cat([dec,ctx],-1); logits=self.out(z)
        logits=logits.masked_fill(torch.arange(self.vocab_size,device=logits.device)[None,None,:]<EOS,float('-inf'))
        gen=logits.softmax(-1); gate=self.gate(torch.cat([z,e],-1)).sigmoid()
        dist=torch.nn.functional.pad(gate*gen,(0,extra))
        dist=dist.scatter_add(2,src_ids[:,None,:].expand(-1,prev.shape[1],-1),(1-gate)*attn)
        return dist,state,attn,gate
    def forward(self,x,ids,lengths,prev,extra):
        enc,state,mask=self.encode(x,lengths)
        return self.decode(prev,state,enc,mask,ids,extra)[0]

@dataclass
class PointerEditor:
    model:PointerNetwork
    vocab:dict
    @classmethod
    def load(cls,directory=MODEL_DIR):
        p=Path(directory); m=json.loads((p/'metadata.json').read_text()); net=PointerNetwork(len(m['vocab'])); net.load_state_dict(torch.load(p/'weights.pt',map_location='cpu',weights_only=True)); net.eval(); return cls(net,m['vocab'])
    @torch.inference_mode()
    def generate(self,text):
        check(text); s=tokenize(text); ids,oov=extended_ids(s,self.vocab); x=torch.tensor([[self.vocab.get(v,UNK) for v in s]]); si=torch.tensor([ids]); enc,state,mask=self.model.encode(x,torch.tensor([len(s)])); prev=torch.tensor([[BOS]]); tokens=[]; trace=[]; inv={v:k for k,v in self.vocab.items()}; ended=False
        for _ in range(min(192,2*len(s)+12)):
            dist,state,attn,gate=self.model.decode(prev,state,enc,mask,si,len(oov)); i=int(dist[0,0].argmax())
            if i==EOS: ended=True; break
            t=inv[i] if i<len(inv) else oov[i-len(inv)]
            tokens.append(t); trace.append({'token':t,'source_oov_copy':i>=len(inv),'generation_gate':float(gate[0,0,0])}); prev=torch.tensor([[i if i<len(inv) else UNK]])
        return {'candidate':''.join(tokens),'terminated':ended,'trace':trace,'source_tokens':s}
    def raw(self,text): return self.generate(text)['candidate']

def review(text,editor=None):
    check(text); units,_=analyze(text)
    base={'version':VERSION,'original':text,'output':text,'suggestion':None,'applied':False,'semantic_equivalence_verified':False,'external_api_calls':0,'model_called':False}
    if text!=text.strip() or not units: raise ValueError('nonempty text without surrounding whitespace required')
    if any(u.protected for u in units) or PROTECTED.search(text) or RISK.search(text): return {**base,'status':'protected'}
    if len(units)!=1: return {**base,'status':'unverified','reason':'multi_sentence_review_not_supported'}
    g=(editor or PointerEditor.load()).generate(text)
    base['model_called']=True; candidate=g['candidate']
    if not g['terminated'] or len(candidate)>180 or not candidate.strip(): return {**base,'status':'blocked','reason':'invalid_generation'}
    if not audit(text,candidate)['passed'] or signature(text)!=signature(candidate): return {**base,'status':'blocked','reason':'surface_invariants'}
    target_units,_=analyze(candidate)
    if len(target_units)!=1: return {**base,'status':'unverified','reason':'sentence_boundary_changed'}
    class Fixed:
        def raw(self,_): return candidate
    return single_review(text,Fixed())
