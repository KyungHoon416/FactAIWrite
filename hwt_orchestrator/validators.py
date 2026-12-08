"""Deterministic verifier for correction candidates from HWT neural editors.

A neural editor may *propose* any string; a candidate is accepted only if every
difference from the source is one of the correction types below and each
change is linguistically licensed. This is how free model output is kept from
reaching the preview (e.g. "팀장은 -> 팀장는", "도서관에서 책 -> 도서관에 서책").

Pure Python, no model, no LLM.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher

PARTICLE_PAIRS = {"을": "를", "를": "을", "은": "는", "는": "은", "과": "와", "와": "과", "이": "가", "가": "이"}
NEEDS_BATCHIM = set("을은과이")
PARTICLE_END = "을를이가은는에과와로도"
# Bound nouns that follow an adnominal (-ㄴ/-ㄹ) form. "데" is excluded: "하는데" is
# usually the connective ending, not "하는 데".
BOUND_NOUNS = ("수", "것", "때", "만큼", "뿐", "줄")
ADNOMINAL_FINALS = (4, 8)  # jong index of ㄴ, ㄹ (할, 한, 하는, 좋은 ...)
# Particles whose syllable rarely occurs inside a noun. 이/가/과/와 are excluded:
# 결과물, 성과급, 놀이터, 자가진단 would be split (found on a real document).
SPLIT_AFTER = set("을를은는")
SPELLING = {("되요", "돼요"), ("되서", "돼서"), ("되야", "돼야"), ("됬", "됐"), ("할께요", "할게요"),
            ("몇일", "며칠"), ("몇 일", "며칠"), ("안았", "않았"), ("안습", "않습"), ("안고", "않고"),
            # r4: 습니다 ending typos and the old 읍니다 spelling.
            ("습니디", "습니다"), ("습나다", "습니다"), ("슴니다", "습니다"), ("니니다", "니다"),
            ("읍니다", "습니다")}
# r4: past/future syllables typed with ㅅ instead of ㅆ (했 -> 햇, 겠 -> 겟). Only these
# syllables, only before 습/다/고/지; 빼앗- (to take away) is excluded.
PAST_FIXES = {chr(ord(c) - 1): c for c in "했았었겠됐왔봤졌셨웠렸였갔섰썼냈쳤켰혔"}
PAST_NEXT = ("습", "다", "고", "지")
BOUNDARY = " ,.!?)"
# Syllables that continue an ending after 은/는/을/를/에 (하는데, 할지, 하는걸, 에게 ...).
CONTINUATION = set("게서는도의만나까부랑요야며고든다데지걸")
CONTINUATION_PREFIXES = ("수록",)  # 먹을수록 is one word


def jong(ch: str) -> int:
    return (ord(ch) - 0xAC00) % 28 if "가" <= ch <= "힣" else -1


def particle_ok(stem: str, particle: str) -> bool:
    """Allomorph agrees with the stem's final consonant."""
    j = jong(stem)
    if j < 0:
        return False
    if particle in ("으로", "로"):
        return (particle == "으로") == (j > 0 and j != 8)
    return (particle in NEEDS_BATCHIM) == (j > 0)


# Directions that are safe without a lexicon. Disallowed directions collide with
# very common words: 가->이 (전문가, 평가), 과->와 (효과, 소아과), 는->은 (있는, 없는).
SAFE_SWAPS = {("을", "를"), ("를", "을"), ("은", "는"), ("이", "가"), ("와", "과")}
# A vowel-final syllable + 은/을 is very often a verb/adjective form, not a
# particle: 더 나은(낫다), 지은(짓다), 이은(잇다), 나을 수 ... One-syllable stems
# are therefore never "corrected" (found on a real document: 더 나은 -> 나는).
MIN_STEM = {("을", "를"): 2, ("이", "가"): 2, ("은", "는"): 2}  # 마을, 가을, 사이, 나이, 나은 ...
NOUN_ENDINGS = ("마을", "가을", "노을", "고을", "가까이")
# ㅅ/ㄷ/ㅂ-irregular adnominal forms that end like a particle (also inside longer
# tokens written without a space, e.g. 더나은).
ADNOMINAL_ENDINGS = tuple(stem + end for stem in ("나", "지", "이", "부", "그", "저", "자", "무", "누", "구")
                          for end in ("은", "을"))


def _token(src: str, i: int) -> str:
    """Hangul run ending at src[i] (the eojeol up to and including the particle)."""
    start = i
    while start > 0 and "가" <= src[start - 1] <= "힣":
        start -= 1
    return src[start:i + 1]


def _particle_change(src: str, cand: str, i: int, j: int, k: int, l: int) -> bool:
    """One particle syllable swapped for its allomorph, fixing agreement."""
    if j - i != 1 or l - k != 1 or (src[i], cand[k]) not in SAFE_SWAPS:
        return False
    if i == 0 or j < len(src) and src[j] not in BOUNDARY:
        return False
    token = _token(src, i)
    if len(token) - 1 < MIN_STEM.get((src[i], cand[k]), 1) or token.endswith(NOUN_ENDINGS + ADNOMINAL_ENDINGS):
        return False
    stem = src[i - 1]
    return not particle_ok(stem, src[i]) and particle_ok(stem, cand[k])


def _ro_change(src: str, cand: str, i: int, j: int, k: int, l: int) -> bool:
    a, b = src[i:j], cand[k:l]
    if {a, b} not in ({"으", ""},):
        return False
    # Only "X으로 -> X로" is safe; "로 -> 으로" collides with 경로, 진로, 통로 ...
    if src[i:i + 2] != "으로" or cand[k:k + 1] != "로" or i == 0:
        return False
    if i + 2 < len(src) and src[i + 2] not in BOUNDARY:
        return False
    stem = src[i - 1]
    return not particle_ok(stem, "으로") and particle_ok(stem, "로")


def _space_insert(src: str, i: int) -> bool:
    """A space inserted at src[i] is licensed after a particle or before a bound noun."""
    if i <= 0 or i >= len(src) or src[i - 1] == " " or src[i] == " ":
        return False
    # After a particle: agreeing 을/를/은/는, or 에; the next syllable must not
    # continue a longer particle/ending (에게, 에서, 은데, 는다 ...).
    if src[i] in CONTINUATION or src.startswith(CONTINUATION_PREFIXES, i):
        after_particle = False
    elif src[i - 1] in SPLIT_AFTER:
        after_particle = i >= 2 and particle_ok(src[i - 2], src[i - 1])
    else:
        after_particle = src[i - 1] == "에"
    # Before a bound noun only right after an adnominal form (할수 -> 할 수), never
    # after a determiner or noun (그만큼, 이것, 그때, 나뿐 stay joined).
    before_bound = jong(src[i - 1]) in ADNOMINAL_FINALS and any(
        src.startswith(n, i) and (i + len(n) == len(src) or src[i + len(n)] in " 이을를은는도가에의과와" + BOUNDARY)
        for n in BOUND_NOUNS)
    negation = src[i - 1] == "지" and src[i] in "않못"  # 하지않고 -> 하지 않고
    return after_particle or before_bound or negation


def _space_delete(src: str, i: int) -> bool:
    """Deleting the space at src[i] is licensed only to re-attach a detached particle."""
    if src[i] != " " or i == 0 or i + 1 >= len(src):
        return False
    # "이" is left out: "그리고 이 문제" (determiner) must keep its space.
    m = re.match(r"(을|를|은|는|가|과|와|도|에서|에게|에|으로|로)(?=[ ,.!?]|$)", src[i + 1:])
    if not m or not "가" <= src[i - 1] <= "힣":
        return False
    particle = m.group(1)
    return particle not in PARTICLE_PAIRS or particle_ok(src[i - 1], particle)


QUOTED = re.compile(r"“[^”]*”|\"[^\"]*\"|‘[^’]*’|'[^']*'|「[^」]*」|『[^』]*』")


def _inside_quotes(src: str, i: int, j: int) -> bool:
    return any(m.start() <= i and j <= m.end() or m.start() < j and i < m.end() for m in QUOTED.finditer(src))


def _past_fix(src: str, cand: str, i: int, j: int, k: int, l: int) -> bool:
    if j - i != 1 or l - k != 1 or PAST_FIXES.get(src[i]) != cand[k]:
        return False
    if not src.startswith(PAST_NEXT, j):
        return False
    return not (src[i] == "앗" and i > 0 and src[i - 1] == "빼")


def _hangul_word(text: str) -> bool:
    return len(text) >= 2 and all("가" <= c <= "힣" for c in text)


def _duplicate_delete(src: str, i: int, j: int) -> bool:
    """Deleting a repeated word: "노력 노력해" -> "노력해" (either alignment)."""
    d = src[i:j]
    if d.endswith(" ") and _hangul_word(d[:-1]) and (i == 0 or src[i - 1] == " ") and src.startswith(d[:-1], j):
        return True
    word = d[1:]
    start = i - len(word)
    return (d.startswith(" ") and _hangul_word(word) and start >= 0 and src[start:i] == word
            and (start == 0 or src[start - 1] == " ") and j < len(src) and "가" <= src[j] <= "힣")


def verify_correction(src: str, cand: str) -> dict:
    """Return {'ok': bool, 'types': [...], 'reason': str|None}."""
    if not isinstance(cand, str) or not cand or cand == src:
        return {"ok": False, "types": [], "reason": "no_change"}
    if abs(len(cand) - len(src)) > max(4, len(src) // 10):
        return {"ok": False, "types": [], "reason": "length_change"}
    types = []
    # Spelling-table fixes are applied as exact substring replacements first;
    # whatever difference remains must be licensed by the rules below.
    base = src
    for wrong, right in sorted(SPELLING, key=lambda p: -len(p[0])):
        if wrong in base and right in cand and wrong not in cand:
            for m in re.finditer(re.escape(wrong), base):
                if _inside_quotes(base, m.start(), m.end()):
                    return {"ok": False, "types": [], "reason": "quoted_text"}
            base = base.replace(wrong, right); types.append("spelling")
    # Repeated words ("노력 노력해"): remove the duplicate first when the candidate
    # dropped it, so the character alignment below cannot split it oddly.
    for m in list(re.finditer(r"(?<![가-힣])([가-힣]{2,}) (?=\1)", base))[::-1]:
        pair = m.group(1) + " " + m.group(1)
        if cand.count(pair) < base.count(pair) and not _inside_quotes(base, m.start(), m.end()):
            base = base[:m.start()] + base[m.end():]; types.append("duplicate")
    for tag, i, j, k, l in SequenceMatcher(None, base, cand, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if _inside_quotes(base, i, max(j, i + 1)):
            return {"ok": False, "types": types, "reason": "quoted_text"}
        if tag == "insert" and cand[k:l] == " " and _space_insert(base, i):
            types.append("spacing"); continue
        if tag == "delete" and base[i:j] == " " and _space_delete(base, i):
            types.append("spacing"); continue
        if tag == "replace" and _particle_change(base, cand, i, j, k, l):
            types.append("particle"); continue
        if tag in ("insert", "delete") and _ro_change(base, cand, i, j, k, l):
            types.append("particle"); continue
        if tag == "replace" and _past_fix(base, cand, i, j, k, l):
            types.append("spelling"); continue
        if tag == "delete" and _duplicate_delete(base, i, j):
            types.append("duplicate"); continue
        return {"ok": False, "types": types, "reason": f"unlicensed_{tag}"}
    return {"ok": bool(types), "types": sorted(set(types)), "reason": None if types else "no_change"}
