"""Request-local writing advice and conservative Korean phrase alternatives.

No storage or inference here. A match only nominates an exact transformation.
The caller still checks meaning, factual invariants, conflicts and the document.
"""
from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass

PROFILES = {
    "general": ("일반 문서", "자연스러운 어휘와 간결한 문장"),
    "resume": ("자기소개서", "경험과 역할을 구체적으로 드러내는 표현"),
    "cv": ("이력서", "담당 업무와 성과의 일관된 표기"),
    "business": ("업무 문서", "명확한 요청과 간결한 업무 표현"),
    "academic": ("학술 문서", "전문용어를 유지하는 객관적인 서술"),
    "report": ("보고서", "수치와 조건을 유지하는 간결한 보고"),
}
ENGINE_GENRE = {"cv": "resume", "report": "business"}


@dataclass(frozen=True)
class Phrase:
    pattern: re.Pattern
    replacement: str
    reason: str
    profiles: tuple
    kind: str


def phrase(pattern, replacement, reason, profiles=tuple(PROFILES), kind="style"):
    return Phrase(re.compile(r"(?<!\w)" + pattern), replacement, reason, profiles, kind)


PROSE = ("general", "resume", "cv", "business", "report")
CAREER = ("general", "resume", "cv")
OFFICE = ("business", "report")
BRIEF = "같은 뜻을 더 짧게 표현합니다."
VERB = "명사와 보조 동사를 하나의 동작으로 표현합니다."
REDUNDANT = "의미가 겹치는 말을 줄입니다."
ACTIVE = "겹친 피동 표현을 한 번만 씁니다."
ORTHOGRAPHY = "문맥과 표준 표기에 맞춘 수정입니다."

RULES = (
    phrase(r"사전에 미리(?= )", "미리", REDUNDANT),
    phrase(r"미리 사전에(?= )", "미리", REDUNDANT),
    phrase(r"서로 상호(?= )", "서로", REDUNDANT),
    phrase(r"각각의 개별(?= )", "개별", REDUNDANT),
    phrase(r"매번 항상(?= )", "항상", REDUNDANT),
    phrase(r"다시 재검토(?=하|했|를)", "재검토", REDUNDANT),
    phrase(r"당장 눈앞의(?= )", "눈앞의", REDUNDANT, PROSE),
    phrase(r"근본적인 원인(?=[이가을의은도만\s,.!?]|$)", "근본 원인", BRIEF),
    phrase(r"(기술|실질|구체|장기|단기|전문|전반)적인 (?=시야|관점|접근|목표|계획|방안|전략|문제|지원)", r"\1적 ", BRIEF, PROSE),
    phrase(r"많은 성장을 할 수 (있었습니다|있습니다|있었고|있었으며)(?=[ .,!]|$)", r"크게 성장할 수 \1", VERB, CAREER),
    phrase(r"(개발|기획|설계|운영|분석|검토|연구) 업무를 하면서(?= )", r"\1하면서", VERB, CAREER),
    phrase(r"(개선|개발|분석|협업|해결|정리|준비|설계)하는 과정에서(?= )", r"\1하면서", BRIEF, PROSE),
    phrase(r"(분석|개선|검토|연구|정리|협업|조사)하면서(?= )", r"\1하며", "두 동작을 간결하게 연결합니다.", PROSE),
    phrase(r"(개선|수정|설계|개발|정리|활용|확인|공유|적용|변경|지원)하여(?= )", r"\1해", "연결 어미를 줄입니다.", PROSE),
    phrase(r"등의 업무를 수행해 왔습니다(?=[.!?]|$)", "등을 맡아 왔습니다", VERB, CAREER),
    phrase(r"업무의 수행을 진행(했습니다|합니다|하겠습니다)", r"업무를 수행\1", VERB, PROSE),
    phrase(r"(검토|확인|점검|진행|공유|분석)(?:을|를) 하도록 하겠습니다(?=[.!?]|$)", r"\1하겠습니다", VERB, PROSE),
    phrase(r"검토를 가지겠습니다(?=[.!?]|$)", "검토하겠습니다", "번역투 대신 직접적인 동사를 씁니다.", PROSE),
    phrase(r"역할을 진행(했습니다|합니다|하겠습니다)", r"역할을 수행\1", "‘역할’에 어울리는 동사를 씁니다.", PROSE),
    phrase(r"(검토|완료|수정|확인|해결|개선|변경)(이|가)? 되어졌(습니다|다|고)", r"\1\2 됐\3", ACTIVE),
    phrase(r"(검토|완료|수정|확인|해결|개선|변경)되어졌(습니다|다|고)", r"\1됐\2", ACTIVE),
    phrase(r"방식의 문제라고(?= (?:생각|판단|보))", "방식이 문제라고", "주어와 서술어를 직접 연결합니다.", PROSE),
    phrase(r"정도 소요되는 문제가 있었습니다(?=[.!?]|$)", "정도 걸리는 문제가 있었습니다", "시간을 나타내는 서술어를 쉬운 말로 바꿉니다.", CAREER),
    phrase(r"이러한 경험을 통해(?= )", "이 경험을 통해", BRIEF, CAREER),
    phrase(r"서비스 전체의 구조(?=[를가도는에\s,.!?]|$)", "서비스 전체 구조", "명사 사이의 조사를 줄입니다.", PROSE),
    phrase(r"저의 (강점|장점|목표|역할|경험|생각)(?=[은는이가을를\s,.!?]|$)", r"제 \1", BRIEF, CAREER),
    phrase(r"해결 방법을(?= (?:찾|모색|논의))", "해결책을", BRIEF, PROSE),
    phrase(r"주어진 업무를 수행하는 것에 만족하지 않고", "주어진 업무를 수행하는 데 그치지 않고",
           "부정과 이후 행동을 유지하면서 표현을 다듬습니다.", CAREER),
    phrase(r"제가 가지고 있는 (강점|경험|역량)", r"제가 갖춘 \1", BRIEF, ("resume",)),
    phrase(r"저는 개인적으로(?= )", "저는", REDUNDANT, ("resume",)),
    phrase(r"담당 업무는 (개발|관리|기획|분석|운영) 업무", r"담당 업무는 \1", REDUNDANT, ("cv",)),
    phrase(r"담당하는 역할을 맡았습니다(?=[.]|$)", "담당했습니다", REDUNDANT, ("cv",)),
    phrase(r"확인을 부탁드리겠습니다(?=[.]|$)", "확인 부탁드립니다", "요청의 뜻과 높임을 유지합니다.", OFFICE),
    phrase(r"공유를 드리겠습니다(?=[.]|$)", "공유하겠습니다", VERB, OFFICE),
    phrase(r"보고를 드리겠습니다(?=[.]|$)", "보고드리겠습니다", VERB, ("report",)),
    phrase(r"조사 결과에 의하면(?= )", "조사 결과에 따르면", "근거를 직접 밝힙니다.", ("report",)),
    phrase(r"연구 결과에 의하면(?= )", "연구 결과에 따르면", "연구 결과의 출처를 간단히 밝힙니다.", ("academic",)),
    phrase(r"분석을 실시하였다(?=[.]|$)", "분석하였다", VERB, ("academic",)),
    phrase(r"왠만(?=한|하|해)", "웬만", ORTHOGRAPHY, kind="spelling"),
    phrase(r"역활(?=[이가을은도로과\s,.!?]|$)", "역할", ORTHOGRAPHY, kind="spelling"),
    phrase(r"어떻해(?=[.!?]|$)", "어떡해", ORTHOGRAPHY, kind="spelling"),
    phrase(r"할수록 더 더욱(?= )", "할수록 더욱", REDUNDANT),
    phrase(r"할수 (?=있|없)", "할 수 ", ORTHOGRAPHY, kind="spacing"),
    phrase(r"(검토|개발|작업|확인|점검)중(?=입니다|이었습니다|인 |이다[.]|에 )", r"\1 중", "의존 명사 ‘중’을 띄어 씁니다.", kind="spacing"),
)


def phrases(s, profile):
    """Emit only complete, local, reversible alternatives."""
    for rule in RULES:
        if profile not in rule.profiles:
            continue
        for match in rule.pattern.finditer(s):
            a, b = match.span()
            replacement = match.expand(rule.replacement)
            # Keep spaces identical at the edge of a patch.
            if replacement.endswith(" ") and s[b-1] == " ":
                replacement = replacement[:-1]
                b -= 1
            if a < b and replacement and replacement != s[a:b]:
                yield a, b, replacement, rule.kind, rule.reason

def writing_notes(report, mask, profile):
    """Read-only navigation hints, kept separate from selectable edits."""
    text = report["original"]
    units = report["units"]
    ctx = report.get("context", {})
    diag = ctx.get("diagnostics", {})
    discourse = ctx.get("reference_and_mention_analysis", {})
    notes, counts, visited = [], Counter(), set()

    def note(kind, a, b, message):
        if (not 0 <= a < b <= len(text) or any(mask[a:b]) or (kind, a) in visited):
            return
        visited.add((kind, a))
        counts[kind] += 1
        # Bound diagnostic payloads, never the correction list.
        if counts[kind] <= 4:
            notes.append({"kind": kind, "start": a, "end": b, "message": message})

    # Combine the two inventories; count only occurrences outside protected text.
    seen_terms = set()
    for item in diag.get("repeated_surface_terms", []) + ctx.get("surface_terms", []):
        term = item.get("term") or item.get("text")
        if term in seen_terms or not term or len(term) > 35:
            continue
        seen_terms.add(term)
        hits = [m for m in re.finditer(r"(?<![가-힣A-Za-z])" + re.escape(term) + r"(?![가-힣A-Za-z])", text)
                if not any(mask[m.start():m.end()])]
        if len(hits) >= 3:
            note("반복 어휘", *hits[1].span(), f"‘{term}’ 표현이 {len(hits)}번 나옵니다. 꼭 필요한 반복인지 확인하세요.")
    if diag.get("nominal_action_count"):
        for m in re.finditer(r"[가-힣]+[을를] (?:진행|수행)[가-힣]*", text):
            note("명사형 표현", *m.span(), "행동을 동사 하나로 나타낼 수 있는지 살펴보세요.")
    for ref in discourse.get("references", []):
        if ref["status"] == "unresolved" and len(ref["candidates"]) != 1:
            note("지시어", ref["start"], ref["end"], "앞의 어떤 대상을 가리키는지 문맥으로 분명히 알 수 있는지 확인하세요.")
    for repeated in discourse.get("repeated_sentences", []):
        for index in repeated["units"][1:]:
            if index < len(units) and units[index]["text"] == repeated["text"]:
                u = units[index]
                note("문장 반복", u["start"], u["end"], "앞에서 쓴 문장이 그대로 반복됩니다.")
    cues = {link["current"]: link["cue"] for link in ctx.get("explicit_discourse_cues", [])}
    previous_words, last_cue, previous, ending, run = set(), None, None, "", 0
    last_tone = {}
    long_count = 0
    for u in units:
        start, s = u["start"], u["text"]
        safe = "".join(" " if mask[start+i] else ch for i, ch in enumerate(s))
        if diag.get("long_sentence_notice") and len(s) > 100:
            long_count += 1
            places = list(re.finditer(r"[,，] |(?:했고|했으며|했지만|하면서|하여|했고요|하였고) ", safe))
            if places:
                cut = min(places, key=lambda m: abs(m.end()-len(s)//2))
                note("긴 문장", start+cut.start(), start+cut.end(), f"{len(s)}자입니다. 이 연결부에서 두 문장으로 나눌 수 있는지 살펴보세요.")
            else:
                first = re.search(r"\S+", safe)
                if first:
                    note("긴 문장", start+first.start(), start+first.end(), f"{len(s)}자입니다. 핵심 행동 단위로 나눌 수 있는지 확인하세요.")
        words = set(re.findall(r"[가-힣A-Za-z]{2,}", safe))
        same = previous is not None and u["paragraph"] == previous["paragraph"]
        if (same and len(words) >= 5 and len(previous_words & words) / len(previous_words | words) >= .75
                and previous["text"] != s):
            note("내용 반복", start, u["end"], "앞 문장과 주요 단어가 겹칩니다. 두 문장이 전하는 차이를 확인하세요.")
        cue = cues.get(u["id"])
        if cue and (cue == last_cue or not same and cue in ("따라서", "그러나", "다만")):
            note("연결어", start, start+len(cue), "앞 문장이나 문단과의 관계에 맞는 연결어인지 확인하세요.")
        match = re.search(r"(했습니다|있었습니다|있습니다|하였습니다|하겠습니다|합니다|입니다|했습니다만|하였다|했다|한다|해요|했어요)[.!?]?$", safe)
        if match:
            value = match[1]
            run = run+1 if value == ending and same else 1
            ending = value
            if run == 3:
                note("종결 표현", start+match.start(), u["end"], "같은 종결 표현이 세 번 이어집니다. 문장 흐름을 살펴보세요.")
            tone = "격식체" if value.endswith("니다") else "해요체" if value.endswith("요") else "평서체"
            if last_tone and tone != last_tone["tone"]:
                msg = "문장" if same else "문단"
                note("문체 일관성", start+match.start(), u["end"], f"앞 {msg}과 종결 방식이 다릅니다. 높임과 문체를 확인하세요.")
            if (same and last_tone and ("겠" in value) != ("겠" in last_tone["end"])
                    and ("했" in value + last_tone["end"]) and not re.search("앞으로|향후|지난|목표|계획|당시", safe)):
                note("시제", start+match.start(), u["end"], "과거 경험과 앞으로의 계획이 바뀌는 지점입니다. 시간 표현이 분명한지 확인하세요.")
            last_tone = {"tone": tone, "end": value}
        else:
            ending, run = "", 0
        for m in re.finditer(r"(?:이유는|원인은) .{1,85}(?:때문입니다|때문이다)|목표는 .{1,65}(?:하고자 합니다|하겠습니다)", safe):
            note("주어와 서술어", start+m.start(), start+m.end(), "앞의 명사와 문장 끝의 서술어가 자연스럽게 호응하는지 확인하세요.")
        for m in re.finditer(r"(?<!\w)(?:매우|정말|상당히|너무|아주)(?: (?:매우|정말|상당히|너무|아주))+(?!\w)", safe):
            note("수식어", start+m.start(), start+m.end(), "강조 표현이 겹칩니다. 하나만 남겨도 뜻이 통하는지 확인하세요.")
        if profile in CAREER:
            for m in re.finditer(r"(?:다양한|많은|풍부한) (?:노력|경험|성과|역량)|최선을 다했", safe):
                note("구체성", start+m.start(), start+m.end(), "본인이 맡은 일과 확인 가능한 결과로 구체화할 수 있는지 살펴보세요.")
        if profile == "academic":
            for m in re.finditer(r"매우 놀라운|획기적인|당연히|무조건", safe):
                note("객관성", start+m.start(), start+m.end(), "근거가 뒷받침하는 범위에서 객관적으로 표현하세요.")
        if profile == "report":
            for m in re.finditer(r"대폭|급격히|큰 폭으로", safe):
                note("보고 근거", start+m.start(), start+m.end(), "비교 시점과 근거 수치가 원문에 명시되어 있는지 확인하세요.")
        if profile == "cv" and re.search(r"\d{4}[./-]\d{1,2}", safe):
            for m in re.finditer(r"\d{4}[./-]\d{1,2}", safe):
                note("경력 표기", start+m.start(), start+m.end(), "경력 기간의 날짜 표기와 종료 시점을 확인하세요.")
        previous, previous_words, last_cue = u, words, cue
    name, focus = PROFILES[profile]
    return {"profile": name, "focus": focus, "paragraphs": len({u["paragraph"] for u in units}),
            "units": len(units), "long_units": long_count, "counts": dict(counts),
            "notes": sorted(notes, key=lambda row: row["start"])}
