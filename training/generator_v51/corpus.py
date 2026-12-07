"""Synthetic source/target pairs for the v51 style generator.

Every sentence is assembled from a structure (context, object, 하다-verb,
ending) and rendered twice: once in a wordier source style and once in the
house target style. Both renderings share the same structure, so they share
content, particles, connectives and tense by construction. Every changed pair
is then filtered through the service's own `candidate_checks`; pairs the
service would reject are dropped.

House style (non-structure edits only):
  X하여 -> X해,  하였고 -> 했고,  하였으며 -> 했으며,  하였습니다 -> 했습니다.
Sentences already in house style are kept as identity pairs (copy training).

Splits are by vocabulary: 20% of verbs and objects appear only in `test`, so
the test set measures copying of unseen words, not memorisation.
Provenance: synthetic_developer (written for this project; no external text).
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import random
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "hwt_engine_v50"))
sys.path.insert(0, str(ROOT))

VERBS = """분석 개선 구축 검토 정리 공유 관리 운영 개발 설계 도입 적용 수행 점검 보완 조율 협의 준비 작성
제안 기획 정비 자동화 최적화 표준화 문서화 시각화 측정 검증 배포 모니터링 리팩터링 테스트 지원 교육
발표 조사 수집 비교 평가 기록 확인 전달 요약 개편 통합 이전 구현 학습 연구 설명 보고 안내 정의 추적
진단 재설계 경량화 모듈화 고도화 체계화 단순화 간소화 내재화 공식화 정량화 재구성 점검 설득 지도""".split()

OBJECTS = """기존 데이터 구조|레거시 시스템|고객 요구사항|배포 절차|API 응답 형식|업무 매뉴얼|주간 보고서|회의 안건
|서비스 장애 원인|테스트 시나리오|앱 화면 구성|결제 흐름|로그 수집 방식|코드 리뷰 문화|신규 기능 요구사항
|사용자 피드백|실험 결과|설문 응답|선행 연구|데이터 전처리 과정|운영 지표|빌드 파이프라인|권한 관리 정책
|네트워크 통신 모듈|캐시 전략|화면 전환 애니메이션|푸시 알림 기능|검색 기능|추천 알고리즘|재고 현황|매출 자료
|프로젝트 일정|개발 표준|협업 도구|온보딩 자료|교육 과정|품질 기준|접근성 점검 항목|성능 병목 구간
|메모리 사용량|데이터베이스 스키마|백업 정책|장애 대응 절차|릴리스 노트|요구사항 정의서|설계 문서|모델 학습 과정
|실험 설계|분석 보고서|연구 계획|발표 자료|고객 상담 기록|문의 처리 흐름|정산 프로세스|계정 관리 화면
|광고 성과 데이터|마케팅 캠페인|브랜드 가이드|채용 절차|평가 기준|예산 계획|구매 요청서|출장 보고서
|사내 위키|기술 부채 목록|모바일 애플리케이션|웹 서비스|리포트 데이터 연동 방식|XML 기반 처리 구조
|JSON 기반 처리 구조|iOS 앱 아키텍처|Swift 코드베이스|Objective-C 모듈|사용자 경험|업무 효율성|팀의 개발 역량
|지식 공유 문화|서비스 운영 경험|문제 해결 과정|핵심 기능|주요 일정|세부 지침|점검 결과|개선 방안""".replace("\n", "").split("|")

MODIFIERS = ["", "", "", "복잡했던 ", "흩어져 있던 ", "반복되는 ", "새로운 ", "핵심적인 ", "주요 ", "전반적인 ", "세부적인 "]

CONTEXTS = """프로젝트 초기에|약 7년간|지난 3년 동안|입사 후|팀 내에서|매주|분기마다|신규 서비스 출시 전에|운영 과정에서
|고객사와 함께|Swift와 Objective-C를 기반으로|JSON 기반으로|2주 단위로|매일 아침|첫 달에|하반기에|상반기에
|여러 부서와 함께|동료들과 함께|현업 담당자와 함께|외부 파트너와 함께|사내 세미나에서|주간 회의에서
|약 1년 반 동안|5명의 팀원과 함께|10여 개의 프로젝트에서|대학원 과정에서|인턴 기간 동안|실무에서|현장에서
|사용자 관점에서|데이터를 바탕으로|체계적으로|지속적으로|꾸준히|적극적으로|신속하게|면밀하게|단계적으로""".replace("\n", "").split("|")

OPENERS = ["", "", "", "", "특히 ", "또한 ", "실제로 ", "나아가 ", "그 결과 ", "이후 ", "먼저 ", "마지막으로 "]

# (source form, target form, tense). The target form is the house style.
CONNECTIVES = [("하여", "해", "any"), ("해", "해", "any"), ("해서", "해서", "any"), ("하고", "하고", "any"),
               ("하며", "하며", "any"), ("하였고", "했고", "past"), ("했고", "했고", "past"),
               ("하였으며", "했으며", "past"), ("했으며", "했으며", "past")]
FINALS = [("하였습니다", "했습니다", "past"), ("했습니다", "했습니다", "past"), ("합니다", "합니다", "present"),
          ("하고 있습니다", "하고 있습니다", "present"), ("하겠습니다", "하겠습니다", "future"),
          ("하여 왔습니다", "해 왔습니다", "past"), ("해 왔습니다", "해 왔습니다", "past"),
          ("할 수 있었습니다", "할 수 있었습니다", "past")]


# Pseudo-words force the model to learn copying instead of memorising phrases.
# Syllables are common Hangul minus anything the risk/scope patterns react to.
SYLLABLES = [c for c in ("가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호"
                         "구누두루무부수우주추쿠투푸후그느드르므브스으즈츠크트프흐기니디리미비시이지치키티피히"
                         "간난단란만반산안잔찬칸탄판한건넌던런먼번선언전천컨턴펀헌곤논돈론몬본손온존촌콘톤폰혼"
                         "강낭당랑망방상앙장창캉탕팡항경녕령명병성영정청켱텽평형공농동롱몽봉송옹종총콩통퐁홍"
                         "각낙닥락막박삭악작착칵탁팍학결녈렬멸별설열절철켤털펼혈골놀돌롤몰볼솔올졸촐콜톨폴홀")
             if c not in "없않못아니외만"]
LATIN = ["API", "SDK", "UI", "UX", "QA", "CI", "CD", "DB", "AWS", "GCP", "iOS", "MVP", "KPI", "OKR", "B2B", "SaaS"]


def pseudo_word(rng):
    roll = rng.random()
    if roll < .15:
        return rng.choice(LATIN) + rng.choice(["", " ", "-"]) + "".join(rng.choice(SYLLABLES) for _ in range(rng.randint(1, 3)))
    if roll < .25:
        return f"{rng.randint(2, 999)}개 " + "".join(rng.choice(SYLLABLES) for _ in range(rng.randint(2, 3)))
    return "".join(rng.choice(SYLLABLES) for _ in range(rng.randint(2, 4)))


def pseudo_phrase(rng):
    return " ".join(pseudo_word(rng) for _ in range(rng.choices([1, 2, 3], weights=[3, 4, 2])[0]))


def object_particle(word):
    last = word.rstrip()[-1]
    if "가" <= last <= "힣":
        return "을" if (ord(last) - 0xAC00) % 28 else "를"
    return "를"


def clause(rng, verbs, objects, use_context, pseudo=0.0):
    parts = []
    if use_context:
        parts.append(rng.choice(CONTEXTS))
    noun = pseudo_phrase(rng) if rng.random() < pseudo else rng.choice(objects)
    obj = rng.choice(MODIFIERS) + noun
    parts.append(obj + object_particle(obj))
    verb = "".join(rng.choice(SYLLABLES) for _ in range(rng.randint(2, 3))) if rng.random() < pseudo / 2 else rng.choice(verbs)
    return " ".join(parts), verb


def sentence(rng, verbs, objects, pseudo=0.0):
    n = rng.choices([1, 2, 3], weights=[3, 5, 3])[0]
    final_src, final_tgt, tense = rng.choice(FINALS)
    pieces_src, pieces_tgt = [], []
    opener = rng.choice(OPENERS)
    for i in range(n):
        body, verb = clause(rng, verbs, objects, use_context=(i == 0 and rng.random() < .8) or rng.random() < .2,
                            pseudo=pseudo)
        if i == n - 1:
            pieces_src.append(f"{body} {verb}{final_src}")
            pieces_tgt.append(f"{body} {verb}{final_tgt}")
        else:
            options = [c for c in CONNECTIVES if c[2] == "any" or c[2] == tense]
            c_src, c_tgt, _ = rng.choice(options)
            comma = "," if rng.random() < .35 else ""
            pieces_src.append(f"{body} {verb}{c_src}{comma}")
            pieces_tgt.append(f"{body} {verb}{c_tgt}{comma}")
    return opener + " ".join(pieces_src) + ".", opener + " ".join(pieces_tgt) + "."


# ---------------------------------------------------------------------------
# Real sentence frames. Project documents (written for this project) and the
# engine's synthetic data files. Excluded: private_reference, preference and
# review-queue data, personal benchmarks, and engine reports (they may quote
# private examples). Held-out documents form `real_test`.
# ---------------------------------------------------------------------------
import re  # noqa: E402

REAL_DOCS_TRAIN = ["README.md", "docs/01_PRODUCT_PRD.md", "docs/02_UI_UX_SPEC.md", "docs/03_TECH_API_ARCHITECTURE.md",
                   "docs/04_RELEASE_PLAN_QA.md", "docs/05_BUSINESS_OPERATIONS_LEARNING.md",
                   "docs/06_SERVICE_OPERATIONS.md", "docs/07_SERVICE_API.md", "docs/08_SCREEN_DESIGN.md",
                   "docs/09_IMPLEMENTATION_REPORT.md", "docs/10_ENGINE_INVENTORY.md",
                   "docs/11_GENERATION_INTEGRATION.md", "docs/12_FRONTEND_EXPANSION.md", "docs/13_FIREBASE_ARCHITECTURE.md"]
REAL_DOCS_TEST = ["docs/14_BACKEND_ROADMAP.md", "docs/15_GENERATOR_RETRAINING.md", "docs/MEMBER_FRONTEND.md"]
ENGINE_DATA_EXCLUDE = ("preferences", "review_queue", "personal")
HOUSE = [(re.compile(r"(?<=[가-힣])하여(?=[\s,])"), "해"), (re.compile(r"하였"), "했")]


def house_style(text):
    for pattern, value in HOUSE:
        text = pattern.sub(value, text)
    return text


def doc_sentences(path):
    text = (ROOT / path).read_text(encoding="utf-8")
    text = re.sub(r"```.*?```", " ", text, flags=re.S)
    out = []
    for line in text.splitlines():
        line = re.sub(r"^[#>\-*\d.\s|]+", "", line).strip()
        line = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", line).replace("**", "")
        if "|" in line or not line:
            continue
        for sentence in re.split(r"(?<=[.!?])\s+", line):
            sentence = sentence.strip()
            if 10 <= len(sentence) <= 150 and len(re.findall(r"[가-힣]", sentence)) >= len(sentence) * .4:
                out.append(sentence)
    return out


def engine_sentences():
    out = []
    for path in sorted((ROOT / "hwt_engine_v50/data").glob("*.jsonl")):
        if any(word in path.name for word in ENGINE_DATA_EXCLUDE):
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            for key in ("source", "candidate", "reference"):
                value = row.get(key)
                if isinstance(value, str) and 8 <= len(value) <= 150 and "\n" not in value:
                    out.append(value)
    return out


def real_rows(paths, split, include_engine):
    from web_starter.generation import candidate_checks, risk_view
    from clre.reconstruction import PROTECTED, RISK
    from clre.style_core import SCOPE
    sentences = [s for p in paths for s in doc_sentences(p)] + (engine_sentences() if include_engine else [])
    rows, seen = [], set()
    for src in sentences:
        if src in seen or PROTECTED.search(src) or RISK.search(risk_view(src)) or SCOPE.search(src):
            continue
        seen.add(src)
        tgt = house_style(src)
        if tgt != src and candidate_checks(src, tgt, [], False)[1]:
            tgt = None  # the service would reject this edit; keep the sentence as copy-only
        rows.append({"id": f"v51-{split}-{len(rows):05d}", "split": split, "source": src,
                     "reference": tgt if tgt is not None else src, "changed": tgt is not None and tgt != src,
                     "provenance": "project_documents_and_engine_synthetic"})
    return rows


def random_copy_rows(n, seed):
    """Pure copy of random syllable/latin/number strings with punctuation (frame-free copying)."""
    rng = random.Random(seed)
    pool = SYLLABLES + list("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
    rows = []
    while len(rows) < n:
        words = ["".join(rng.choice(pool) for _ in range(rng.randint(1, 5))) for _ in range(rng.randint(3, 22))]
        text = ""
        for i, w in enumerate(words):
            text += w + (rng.choice([" ", " ", " ", ", ", "~", "/", " · "]) if i < len(words) - 1 else rng.choice([".", "?", "!", ""]))
        if 8 <= len(text) <= 150:
            rows.append({"id": f"v51-train-rc{len(rows):05d}", "split": "train", "source": text, "reference": text,
                         "changed": False, "provenance": "random_copy"})
    return rows


def split_vocab(items, seed):
    shuffled = sorted(set(items))
    random.Random(seed).shuffle(shuffled)
    cut = int(len(shuffled) * .8)
    return shuffled[:cut], shuffled[cut:]


def build(n_train=60000, n_valid=2000, n_test=2000, seed=51):
    from web_starter.generation import candidate_checks, risk_view
    from clre.reconstruction import PROTECTED, RISK
    from clre.style_core import SCOPE
    train_verbs, test_verbs = split_vocab(VERBS, seed)
    train_objs, test_objs = split_vocab(OBJECTS, seed + 1)
    # Train/valid mix real phrases with pseudo-words; test uses only held-out real words.
    plan = [("train", n_train, train_verbs, train_objs, .5), ("valid", n_valid, train_verbs, train_objs, .5),
            ("test", n_test, test_verbs, test_objs, 0.0)]
    rng = random.Random(seed)
    seen, rows, dropped = set(), [], {}
    for split, count, verbs, objects, pseudo in plan:
        made = 0
        while made < count:
            src, tgt = sentence(rng, verbs, objects, pseudo)
            if src in seen:
                continue
            seen.add(src)
            # Generation never runs on protected/risk sentences, so neither does training.
            if PROTECTED.search(src) or RISK.search(risk_view(src)) or SCOPE.search(src):
                dropped["risk"] = dropped.get("risk", 0) + 1
                continue
            if src != tgt:
                _, failure, _ = candidate_checks(src, tgt, [], False)
                if failure:
                    dropped[failure] = dropped.get(failure, 0) + 1
                    continue
            rows.append({"id": f"v51-{split}-{made:05d}", "split": split, "source": src, "reference": tgt,
                         "changed": src != tgt, "provenance": "synthetic_developer"})
            made += 1
    return rows, dropped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "training/generator_v51/data/pairs.jsonl")
    args = parser.parse_args()
    rows, dropped = build()
    real_train = real_rows(REAL_DOCS_TRAIN, "train", include_engine=True)
    real_test = real_rows(REAL_DOCS_TEST, "real_test", include_engine=False)
    # Each real frame appears several times so it carries weight next to 60k synthetic rows.
    rows += real_train * 4 + random_copy_rows(10000, 52) + real_test
    print("real_train", len(real_train), "real_changed", sum(r["changed"] for r in real_train),
          "real_test", len(real_test), "real_test_changed", sum(r["changed"] for r in real_test))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    payload = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    args.out.write_text(payload, encoding="utf-8")
    stats = {s: {"n": sum(r["split"] == s for r in rows), "changed": sum(r["split"] == s and r["changed"] for r in rows)}
             for s in ("train", "valid", "test", "real_test")}
    lengths = sorted(len(r["source"]) for r in rows)
    print(json.dumps({"stats": stats, "dropped": dropped, "sha256": hashlib.sha256(payload.encode()).hexdigest(),
                      "len_median": lengths[len(lengths) // 2], "len_max": lengths[-1], "len_min": lengths[0],
                      "len_ge_60": sum(l >= 60 for l in lengths)}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
