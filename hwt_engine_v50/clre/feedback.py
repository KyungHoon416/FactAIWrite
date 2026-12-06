"""Explicit local-only feedback log. A human preference is not semantic validation."""
import json
from pathlib import Path
from datetime import datetime, timezone
from .reconstruction import facts, transform_document

def record_feedback(path, original, preferred, context='neutral', reason='', consent=False):
    if not consent: raise ValueError('Explicit consent is required to store text.')
    if not isinstance(preferred,str) or not preferred.strip(): raise ValueError('preferred text must not be blank')
    result=transform_document(original,context)
    row={'schema_version':1,'timestamp':datetime.now(timezone.utc).isoformat(),
         'original':original,'engine_output':result.output,'preferred':preferred,'context':context,
         'reason':reason,'surface_facts_preserved':facts(original)==facts(preferred),
         'semantic_review':'not_verified','human_preference':True,
         'rules':[e.rule for e in result.edits]}
    with Path(path).open('a',encoding='utf-8') as f: f.write(json.dumps(row,ensure_ascii=False)+'\n')
    return row
