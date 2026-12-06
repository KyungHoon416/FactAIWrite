"""Bounded grammar-constrained neural editorial decoder.
The frozen v2.0 network scores complete legal edit paths (not free-form text).
Unknown constructions copy verbatim. No claim of general semantic equivalence.
"""
import re
from dataclasses import dataclass
from functools import lru_cache
import torch
from .neural_editor import NeuralEditor, MAX_LENGTH, KEEP, align, emit, encode
from .generative import SCOPE
from .reconstruction import PROTECTED, RISK
from .semantic import signature
from .syntax import valid_np

ACTIONS = r'검토|확인|분석|점검|정리|작성'
ENDING = r'하겠습니다|했습니다|할 예정입니다'
NP = r'[가-힣]+(?: [가-힣]+){0,5}'
NOMINAL = re.compile(rf'(?P<obj>{NP})에 대한 (?P<act>{ACTIONS})(?P<case>을|를) 진행(?P<end>{ENDING})\.')
SEQUENCE = re.compile(rf'(?P<obj>{NP})(?P<case>을|를) (?P<act>확인|검토|정리)한 이후에 결과를 공유했습니다\.')
# Ambiguous adverbial/temporal noun phrases are not promoted to objects.
TIME = re.compile(r'(?<!\S)(?:오늘|내일|어제|모레|이번|다음|지난|금일|익일|당일|오전|오후|현재|향후)(?!\S)')


def decompose(char):
    if len(char)!=1 or not '가'<=char<='힣': return None
    offset=ord(char)-0xAC00
    return (offset//588, offset%588//28, offset%28)


def object_particle(noun):
    parts=decompose(noun[-1]) if noun else None
    if parts is None: return None
    return '을' if parts[2] else '를'


def safe_object(obj):
    return bool(obj and valid_np(obj) and not TIME.search(obj) and not SCOPE.search(obj))


def legal_paths(text):
    """Build complete paths so independent token choices cannot corrupt slots."""
    paths=[('copy',text)]
    if PROTECTED.search(text) or RISK.search(text) or SCOPE.search(text): return paths
    m=NOMINAL.fullmatch(text)
    if m and safe_object(m['obj']) and object_particle(m['act'])==m['case']:
        candidate=f"{m['obj']}{object_particle(m['obj'])} {m['act']}{m['end']}."
        if signature(text)==signature(candidate): paths.append(('nominal_object',candidate))
    m=SEQUENCE.fullmatch(text)
    if m and safe_object(m['obj']) and object_particle(m['obj'])==m['case']:
        candidate=text.replace('한 이후에','한 뒤',1)
        if signature(text)==signature(candidate): paths.append(('explicit_sequence',candidate))
    return paths


@dataclass
class GrammarEditor:
    editor: NeuralEditor

    @classmethod
    def load(cls): return cls(NeuralEditor.load())

    @torch.inference_mode()
    def generate(self,text):
        if not isinstance(text,str) or not text.strip() or len(text)>MAX_LENGTH or '\n' in text or '\r' in text:
            raise ValueError('single-line text of 1–180 characters required')
        paths=legal_paths(text)
        labels={a:i for i,a in enumerate(self.editor.actions)}
        if len(paths)==1:
            return {'candidate':text,'rule':'copy','path_count':1,'model_scored':False,'actions':[KEEP]*len(text),'grammar_backend':'bounded_path_decoder'}
        x=torch.tensor([encode(text,self.editor.vocab)])
        logp=self.editor.model(x,torch.tensor([len(text)]))[0].log_softmax(-1)
        scores=[]
        for rule,candidate in paths:
            actions=align(text,candidate)
            if any(a not in labels for a in actions): continue
            score=0.
            for i,a in enumerate(actions):
                # Pool the two object-particle labels into the edit intent. The
                # final consonant of the copied noun determines surface form.
                if rule=='nominal_object' and a in ('EMIT:을','EMIT:를'):
                    score+=float(torch.logsumexp(logp[i,[labels['EMIT:을'],labels['EMIT:를']]],dim=0))
                else: score+=float(logp[i,labels[a]])
            scores.append((score,rule,candidate,actions))
        # A tie prefers the first path (identity). All paths preserve exact slots.
        score,rule,candidate,actions=max(scores,key=lambda v:v[0])
        return {'candidate':emit(text,actions),'rule':rule,'path_count':len(scores),'model_scored':True,'actions':actions,'grammar_backend':'bounded_path_decoder','path_log_score':score}
