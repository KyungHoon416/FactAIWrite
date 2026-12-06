"""Local neural edit transducer for editorial suggestions, not authorship scoring.
A bidirectional GRU encodes characters; a learned decoder predicts emission edits.
No language-model API and no automatic application of unverified edits.
"""
from pathlib import Path
from difflib import SequenceMatcher
from dataclasses import dataclass
import json
import torch
from torch import nn
from torch.nn.utils.rnn import pack_padded_sequence, pad_packed_sequence

ROOT=Path(__file__).resolve().parents[1]
MODEL_DIR=ROOT/'models/neural_editor_v20'
MAX_LENGTH=180
KEEP='COPY'
PAD=0
UNK=1


def align(source,target):
    """Return one emission action per source character, including copied characters."""
    if not source: raise ValueError('empty source')
    out=['']*len(source)
    for tag,i,j,k,l in SequenceMatcher(None,source,target,autojunk=False).get_opcodes():
        if tag=='equal': out[i:j]=list(source[i:j])
        elif tag=='replace': out[i]=target[k:l]
        elif tag=='insert':
            if i==0: raise ValueError('leading insertion not supported in training')
            out[i-1]+=target[k:l]
    return [KEEP if a==b else 'EMIT:'+b for a,b in zip(source,out)]


def emit(source,actions):
    if len(source)!=len(actions): raise ValueError('action length mismatch')
    if any(a!=KEEP and not a.startswith('EMIT:') for a in actions): raise ValueError('invalid action')
    return ''.join(c if a==KEEP else a[5:] for c,a in zip(source,actions))


class EditNetwork(nn.Module):
    def __init__(self,vocab_size,actions,embedding=32,hidden=48):
        super().__init__()
        self.embedding=nn.Embedding(vocab_size,embedding,padding_idx=PAD)
        self.encoder=nn.GRU(embedding,hidden,batch_first=True,bidirectional=True)
        self.decoder=nn.Sequential(nn.Linear(hidden*2,hidden),nn.Tanh(),nn.Linear(hidden,actions))
    def forward(self,x,lengths):
        p=pack_padded_sequence(self.embedding(x),lengths.cpu(),batch_first=True,enforce_sorted=False)
        e,_=self.encoder(p)
        e,_=pad_packed_sequence(e,batch_first=True,total_length=x.shape[1])
        return self.decoder(e)


def encode(text,vocab): return [vocab.get(c,UNK) for c in text]


def batch(rows,vocab,labels):
    lengths=torch.tensor([len(r['source']) for r in rows])
    x=torch.zeros((len(rows),int(lengths.max())),dtype=torch.long)
    y=torch.full_like(x,-100)
    for i,r in enumerate(rows):
        n=len(r['source']); x[i,:n]=torch.tensor(encode(r['source'],vocab)); y[i,:n]=torch.tensor([labels[a] for a in align(r['source'],r['reference'])])
    return x,lengths,y


@dataclass
class NeuralEditor:
    model: EditNetwork
    vocab: dict
    actions: list

    @classmethod
    def load(cls,directory=MODEL_DIR):
        directory=Path(directory)
        meta=json.loads((directory/'metadata.json').read_text(encoding='utf-8'))
        model=EditNetwork(len(meta['vocab'])+2,len(meta['actions']),**meta['architecture'])
        model.load_state_dict(torch.load(directory/'weights.pt',map_location='cpu',weights_only=True))
        model.eval()
        return cls(model,meta['vocab'],meta['actions'])

    @torch.inference_mode()
    def generate(self,text):
        if not isinstance(text,str) or not text.strip() or len(text)>MAX_LENGTH or '\n' in text or '\r' in text:
            raise ValueError('single-line text of 1–180 characters required')
        x=torch.tensor([encode(text,self.vocab)])
        logits=self.model(x,torch.tensor([len(text)]))[0]
        probs=logits.softmax(-1); confidence,indices=probs.max(-1)
        acts=[self.actions[i] for i in indices.tolist()]
        candidate=emit(text,acts)
        return {'candidate':candidate,'actions':acts,'mean_action_confidence':float(confidence.mean()),'unknown_characters':sum(c not in self.vocab for c in text)}
