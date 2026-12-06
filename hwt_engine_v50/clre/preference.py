"""Opt-in, local preference ranking. No authorship or detector score.
Weights are counts of observed feature differences, not trained probabilities.
"""
from dataclasses import dataclass, field
from pathlib import Path
from collections import Counter
import json, re

GRAPH_PATH = Path(__file__).with_name('vocabulary.json')
DEFAULT_DATA = Path(__file__).resolve().parents[1] / 'data' / 'preferences.jsonl'

def features(text, frame):
    if frame == 'action_nominal':
        return {'direct_action': int(not bool(re.search(r'[을를] 진행(?:하겠습니다|할 예정입니다)\.$', text)))}
    if frame == 'action_sequence':
        return {'sequence_han_dui': int('한 뒤 ' in text), 'implicit_reference': int(not text.startswith('해당 내용을 '))}
    if frame == 'greeting':
        return {'greeting_comma': int(bool(re.match(r'^(?:안녕하세요|안녕하십니까|반갑습니다), ', text)))}
    return {}

@dataclass(frozen=True)
class PreferenceProfile:
    weights: dict
    reviewed: dict
    examples: int
    genre_weights: dict = field(default_factory=dict)
    dynamic_reviewed: dict = field(default_factory=dict)

    @classmethod
    def load(cls, path=DEFAULT_DATA):
        # Import lazily so reconstruction can call this module safely.
        from .reconstruction import reconstruct_sentence, facts
        from .dynamic import generate, TYPE_MAP
        from .reconstruction import PROTECTED, RISK
        counts = Counter(); reviewed = {}; n = 0
        genre_weights = {}; dynamic_reviewed = {}
        for line in Path(path).read_text(encoding='utf-8').splitlines():
            if not line.strip(): continue
            row = json.loads(line)
            original, preferred = row['original'], row['preferred']
            context = row.get('context','neutral')
            if row.get('type') in TYPE_MAP:
                genre=TYPE_MAP[row['type']]
                key=(original,context,genre)
                if key in dynamic_reviewed or PROTECTED.search(original) or RISK.search(original): continue
                frame=generate(original,genre)
                variant=next((v for v in frame.variants if v.text==preferred),None) if frame else None
                if variant is None or facts(original)!=facts(preferred): continue
                # Only neutral surface preferences transfer to new inputs.
                # Risky deletions/semantic shifts never become generalized features.
                weights=genre_weights.setdefault(genre,Counter())
                weights.update(variant.features)
                dynamic_reviewed[key]=preferred
                n+=1
                continue
            if (original,context) in reviewed: continue
            _, frame, _, candidates = reconstruct_sentence(original,context)
            special = (frame == 'action_sequence' and original.startswith('해당 내용을 ') and
                       preferred in tuple(c.removeprefix('해당 ') for c in candidates if c.startswith('해당 내용을 ')))
            if frame not in ('action_nominal','action_sequence','greeting') or (preferred not in candidates and not special) or facts(original)!=facts(preferred):
                continue
            before, after = features(original,frame), features(preferred,frame)
            for k in set(before)|set(after):
                # Referential deletion is not a generalizable preference.
                if k != 'implicit_reference': counts[k] += after.get(k,0)-before.get(k,0)
            reviewed[(original,context)] = preferred
            n += 1
        return cls(dict(counts),reviewed,n,{g:dict(w) for g,w in genre_weights.items()},dynamic_reviewed)

    def rank(self, source, context, frame, baseline, candidates):
        graph = json.loads(GRAPH_PATH.read_text(encoding='utf-8'))
        allowed = {(e['from'],e['to']) for e in graph['edges'] if context in e['contexts']}
        pool = list(dict.fromkeys(candidates))
        # Only reuse the exact reviewed deletion, never remove other references automatically.
        exact = self.reviewed.get((source,context))
        if (frame == 'action_sequence' and exact and source.startswith('해당 내용을 ') and
            ('reference_explicit','reference_implicit') in allowed and
            exact in [c.removeprefix('해당 ') for c in pool if c.startswith('해당 내용을 ')]) :
            pool.append(exact)
        def score(c):
            f = features(c,frame)
            if ('greeting_period','greeting_comma') not in allowed: f.pop('greeting_comma',None)
            if ('action_nominal','action_direct') not in allowed: f.pop('direct_action',None)
            if ('sequence_after','sequence_han_dui') not in allowed: f.pop('sequence_han_dui',None)
            s = 0.5 * (c == baseline) + sum(max(-3,min(3,w))*f.get(k,0) for k,w in self.weights.items())
            if c == exact: s += 4
            return s
        ranked = sorted(dict.fromkeys(pool), key=lambda c: (-score(c),c!=baseline,c))
        return ranked[0], tuple(ranked)

    def rank_dynamic(self, source, context, frame, allow_reviewed_edits=False):
        """Only exact user selections can unlock flagged candidates, explicitly opt-in."""
        exact=self.dynamic_reviewed.get((source,context,frame.genre))
        eligible=[v for v in frame.variants if not v.risks or (allow_reviewed_edits and v.text==exact)]
        weights=self.genre_weights.get(frame.genre,{})
        def score(v):
            # The grammar's first safe transformed candidate is the default.
            return (4 if v.text==exact else 0) + sum(min(3,weights.get(f,0)) for f in v.features) + (0.5 if v.text!=source else 0)
        ranked=sorted(eligible,key=lambda v:-score(v))
        return ranked[0], tuple(v.text for v in ranked)
