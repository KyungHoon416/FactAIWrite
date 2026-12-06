"""Bounded graph-assisted editorial composition; not a learned generator.
Only explicit argument/sequence constructions are supported. Unknowns abstain.
"""
import re
from .korean_nlp import analyze_clause, _particle
from .reconstruction import PROTECTED, RISK
from .semantic import signature
from .syntax import particle, valid_np

# Only verbs for which the object relation in '-에 대한 X' is reasonably direct.
ACTIONS = ('검토','확인','분석','점검','조사','비교','검증','정리')
ACT = '|'.join(ACTIONS)
ENDING = r'했습니다|하겠습니다|합니다|할 예정입니다|할 계획입니다'
NOMINAL = re.compile(rf'(?P<left>[가-힣]+(?: [가-힣]+){{0,7}})에 대한 (?P<verb>{ACT})(?P<marker>을|를) 진행(?P<ending>{ENDING})\.')
SEQUENCE = re.compile(rf'(?P<first>[가-힣]+(?: [가-힣]+){{0,10}}) (?P<verb>{ACT})한 (?P<link>이후에|후에|이후) (?P<second>[가-힣]+(?: [가-힣]+){{0,12}})\.')
SCOPE = re.compile(r'(?<!\S)(?:안|못|각각|모두|일부|오직|단지|이미|아직|계속|별도로|직접|함께|다시|먼저|추가로|약)(?!\S)|(?:만|까지|부터|조차|마저|뿐|씩)(?!\S)')

def _graph(s):
    g=analyze_clause(s)
    if g['status']!='heuristic_graph': return None
    if any(n['role'] not in ('subject','topic','object','time','adverb','predicate','recipient','location_or_source') for n in g['nodes']): return None
    return g

def _single_object(g):
    return [n for n in g['nodes'] if n['role']=='object'] if g else []

def _safe(s):
    return not (PROTECTED.search(s) or RISK.search(s) or SCOPE.search(s))

def generate(s):
    """Return rule evidence and candidates; preserve source order and exact slots."""
    if not _safe(s): return []
    out=[]
    m=NOMINAL.fullmatch(s)
    if m and m['marker']==particle(m['verb']):
        # The last phrase is identified by the candidate graph; all preceding spans copied.
        left=m['left']; p=particle(left)
        candidate=f"{left}{p} {m['verb']}{m['ending']}."
        g=_graph(candidate)
        objects=_single_object(g)
        if len(objects)==1 and valid_np(objects[0]['stem_surface']) and g['nodes'][-1]['lemma_hint']==m['verb'] and all(n['role'] in ('subject','topic','time','object','predicate') for n in g['nodes']) and not _particle(objects[0]['stem_surface'].split()[-1]):
            # Do not accept a graph swallowing other case-marked elements into the object.
            obj=objects[0]['stem_surface']; prefix=left[:-len(obj)]
            if left.endswith(obj) and (not prefix or prefix.endswith(' ')) and signature(s)==signature(candidate):
                out.append({'candidate':candidate,'rule':'graph_nominal_object','object':obj,'action':m['verb'],'ending':m['ending'],'graph':g,'policy':'auto'})
    m=SEQUENCE.fullmatch(s)
    if m:
        # Synthetic finite clause is for argument parsing only, not a tense inference.
        first=_graph(f"{m['first']} {m['verb']}합니다.")
        second=_graph(m['second']+'.')
        if len(_single_object(first))==1 and len(_single_object(second))==1:
            if all(valid_np(_single_object(g)[0]['stem_surface']) for g in (first,second)):
                for link in ('뒤','후'):
                    candidate=s[:m.start('link')]+link+s[m.end('link'):]
                    if signature(s)==signature(candidate):
                        out.append({'candidate':candidate,'rule':'graph_explicit_sequence','link':link,'first_graph_synthetic':first,'second_graph':second,'policy':'auto'})
    # Reordering can change information structure: never automatically select it.
    g=_graph(s)
    if g:
        nodes=g['nodes']; times=[n for n in nodes if n['role']=='time']
        if len(times)==1 and times[0]['id']>0 and nodes[0]['role'] in ('subject','topic') and len(_single_object(g))==1:
            t=times[0]; a=nodes[0]
            # Only move an adjacent time span; preserve every other character.
            if t['id']==1 and s[a['end']:t['start']]==' ' and s[t['end']:t['end']+1]==' ':
                c=s[t['start']:t['end']]+' '+s[:a['end']]+s[t['end']:]
                if c!=s and signature(c)==signature(s):
                    out.append({'candidate':c,'rule':'graph_time_fronting','policy':'review','reason':'시간을 문장 앞으로 이동하면 강조점이 달라질 수 있음','graph':g})
    return out
