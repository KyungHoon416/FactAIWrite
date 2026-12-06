"""Local supervised editorial ranker. Synthetic preference labels, not semantic proof."""
import hashlib,json, re
from functools import lru_cache
from pathlib import Path
import torch
from torch import nn
from .style_core import GENRES,invariants
ROOT=Path(__file__).resolve().parents[1]
MODEL=ROOT/'models/editorial_rank_v50'
DIM=512
@lru_cache(maxsize=8192)
def bucket(s): return int.from_bytes(hashlib.blake2b(s.encode(),digest_size=4).digest(),'little')%DIM

def vector(s):
    a=torch.zeros(DIM)
    for n in (2,3):
        for i in range(len(s)-n+1): a[bucket(s[i:i+n])]+=1
    return a/a.norm().clamp_min(1)

def features(a,b,genre):
    u,v=vector(a),vector(b)
    g=[float(genre==x) for x in GENRES]
    scalar=[(len(a)-len(b))/max(1,len(a)),float(a==b),*map(float,invariants(a,b).values()),*g]
    return torch.cat([u,v,v-u,torch.tensor(scalar)])

class EditorialRank(nn.Module):
    def __init__(self):
        super().__init__(); self.encoder=nn.Sequential(nn.Linear(3*DIM+6,48),nn.ReLU()); self.reward=nn.Linear(52,1); self.genre=nn.Linear(48,4)
    def forward(self,x):
        h=self.encoder(x[...,:-4]);return self.reward(torch.cat([h,x[...,-4:]],dim=-1)).squeeze(-1),self.genre(h)
    @torch.inference_mode()
    def score(self,a,b,genre): return float(self(features(a,b,genre).unsqueeze(0))[0].sigmoid()[0])

@lru_cache(maxsize=1)
def load_ranker():
    model=EditorialRank();model.load_state_dict(torch.load(MODEL/'weights.pt',map_location='cpu',weights_only=True));return model.eval()
