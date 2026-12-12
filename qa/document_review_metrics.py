"""Development fixtures only. Run on a complete, version-pinned runtime."""
from argparse import ArgumentParser
from time import perf_counter

from web_starter.app import review
from clre.document_editor import compose
from clre.unified_editorial import pair_evidence
from hwt_orchestrator.orchestrator import active_models, load_models
from qa.review_coverage_benchmark import ERRORS, CLEAN

LETTER = """저는 개발 업무를 하면서 꾸준히 배우는 것을 중요하게 생각합니다. 문제가 발생했을 때 당장 눈앞의 오류를 고치는 데 그치지 않고 근본적인 원인을 찾으려 했습니다. 동료들과 제품을 개선하는 과정에서 개발자로서 많은 성장을 할 수 있었습니다.

작은 팀에서 기능 개발, 운영 지원, 자료 정리 등의 업무를 수행해 왔습니다. 처음에는 자료를 불러오는 데 1~2분 정도 소요되는 문제가 있었습니다. 화면에서 데이터를 처리하는 방식의 문제라고 생각했지만, 요청과 응답을 분석하면서 저장 과정에서 병목이 생긴다는 사실을 확인했습니다. 데이터 처리 구조를 개선하여 대기 시간을 15초 미만으로 단축할 수 있었습니다.

이러한 경험을 통해 서비스 전체의 구조를 이해하는 법을 배웠습니다. 저의 강점은 문제를 발견하면 쉽게 포기하지 않는다는 점입니다. 낯선 과제도 원인을 나눠 살피고 동료와 해결 방법을 찾아가는 편입니다. 현재 다양한 도구를 익히며 기술적인 시야를 넓혀가고 있습니다. 앞으로도 주어진 업무를 수행하는 것에 만족하지 않고, 고객 관점에서 개선 방향을 찾겠습니다."""
CHOICE_DEMO = """팀원들과 협업하여 제품을 개선했습니다. 의견을 재차 물었습니다. 자료를 검토하여 보고서를 작성했습니다. 품질을 재차 검토했습니다. 담당자에게 결과를 공유하고자 합니다. 저는 실무 경험을 축적했습니다. 고객의 요구사항을 확인했습니다. 의견을 분석하여 문제를 해결했습니다. 개발 과정에서 업무 내용을 정리했습니다. 보고서을 작성할때 자료 를 확인했습니다. 저는 팀원으로써 꾸준히 노력했습니다. 원인을 파악하는 것을 중요하게 생각합니다."""

# Each row has exactly one target change, with an already-correct counterpart.
BY_PROFILE = {
    "general": [("사전에 미리 일정을 공유했습니다.", "미리 일정을 공유했습니다."),
                ("업무의 수행을 진행했습니다.", "업무를 수행했습니다."),
                ("역할을 진행했습니다.", "역할을 수행했습니다.")],
    "resume": [("저는 개인적으로 개발을 좋아합니다.", "저는 개발을 좋아합니다."),
               ("저의 강점은 성실함입니다.", "제 강점은 성실함입니다."),
               ("개발자로서 많은 성장을 할 수 있었습니다.", "개발자로서 크게 성장할 수 있었습니다.")],
    "cv": [("담당 업무는 개발 업무입니다.", "담당 업무는 개발입니다."),
           ("기술적인 시야를 넓혔습니다.", "기술적 시야를 넓혔습니다."),
           ("기획 업무를 하면서 배웠습니다.", "기획하면서 배웠습니다.")],
    "business": [("공유를 드리겠습니다.", "공유하겠습니다."),
                 ("확인을 부탁드리겠습니다.", "확인 부탁드립니다."),
                 ("내용을 확인하여 보내겠습니다.", "내용을 확인해 보내겠습니다.")],
    "academic": [("자료를 수집한 뒤 분석을 실시하였다.", "자료를 수집한 뒤 분석하였다."),
                 ("연구 결과에 의하면 효과가 있다.", "연구 결과에 따르면 효과가 있다."),
                 ("두 조건을 각각의 개별 항목으로 구분하였다.", "두 조건을 개별 항목으로 구분하였다.")],
    "report": [("조사 결과에 의하면 참여자는 32명입니다.", "조사 결과에 따르면 참여자는 32명입니다."),
               ("내일까지 보고를 드리겠습니다.", "내일까지 보고드리겠습니다."),
               ("사전에 미리 내용을 전달했습니다.", "미리 내용을 전달했습니다.")],
}
LEGACY = {"cv": "resume", "report": "business"}


def analyze(text, profile, legacy, required=()):
    result = review(text, LEGACY.get(profile, profile) if legacy else profile, False, list(required), neural_mode="standard")
    if not result.get("release_id") or result["status"] == "rolled_back" or result.get("warnings"):
        raise RuntimeError("A complete review is required for this benchmark")
    return result


def selected(result):
    return result["edits"] + [row for row in result.get("review_candidates", []) if row["selectable"]]


def output(result):
    return compose(result["original"], selected(result))[0]


def main():
    args = ArgumentParser(description=__doc__)
    args.add_argument("--legacy", action="store_true", help="Compare same inputs with previous four engine genres")
    args.add_argument("--stress", action="store_true")
    options = args.parse_args()
    legacy = options.legacy
    cfg = active_models()
    load_models(cfg["gap_id"])
    print(cfg["gap_id"], cfg["release_id"])
    for group, cases in (("errors", ERRORS), ("clean", [(s, s) for s in CLEAN])):
        exact = sum(output(analyze(s, "resume", legacy, req[0] if req else [])) == target for s, target, *req in cases)
        print(group, "exact", exact, "/", len(cases))
    for profile, rows in BY_PROFILE.items():
        exact = missed = wrong = false_edits = 0
        for source, target in rows:
            out = output(analyze(source, profile, legacy))
            exact += out == target
            missed += out == source
            wrong += out not in (source, target)
            false_edits += output(analyze(target, profile, legacy)) != target
        print(profile, "targets", len(rows), "exact", exact, "missed", missed, "other", wrong,
              "clean changes", false_edits)
    for t in [CHOICE_DEMO, LETTER]:
        result = analyze(t, "resume", legacy)
        rows = result.get("review_candidates", [])
        print("example", len(t), "regular", len(result["edits"]), "individual", sum(r["selectable"] for r in rows),
              "read-only", sum(not r["selectable"] for r in rows))
        assert all(pair_evidence(t, output(result), selected(result)).values())
    if options.stress:
        for n in (1000, 5000, 10000, 20000):
            text = ((LETTER + "\n\n") * (n // len(LETTER) + 1))[:n]
            start = perf_counter()
            r = analyze(text, "resume", legacy)
            elapsed = perf_counter() - start
            assert all(pair_evidence(text, output(r), selected(r)).values())
            print("chars", n, "seconds", round(elapsed, 3), "selectable", len(selected(r)), flush=True)


if __name__ == "__main__":
    main()
