"""Run with HWT_GAP_VERSION=gap_editor:r5 and python -m qa.review_coverage_benchmark.

Synthetic regression fixtures, not a held-out estimate. Compare all suggested
edits (including optional ones) against an exact target. Do not log documents.
"""
from time import perf_counter

from web_starter.app import review
from clre.document_editor import compose
from hwt_orchestrator.orchestrator import active_models, load_models

ERRORS = [
    ("업무를 꼼꼼이 확인했습니다.", "업무를 꼼꼼히 확인했습니다."),
    ("자기개발을 위해 틈틈히 공부했습니다.", "자기개발을 위해 틈틈이 공부했습니다."),
    ("저는 맡은 일을 금새 끝냈습니다.", "저는 맡은 일을 금세 끝냈습니다."),
    ("팀원으로써 맡은 일을 다했습니다.", "팀원으로서 맡은 일을 다했습니다."),
    ("보고서을 작성할때 자료 를 확인했습니다.", "보고서를 작성할 때 자료를 확인했습니다."),
    ("동료와 의견을 주고 받았습니다.", "동료와 의견을 주고받았습니다."),
    ("프로젝트를 완료할수 있습니다.", "프로젝트를 완료할 수 있습니다."),
    ("몇일 동안 준비했습니다.", "며칠 동안 준비했습니다."),
    ("업무를 꼼꼼이 살피고 꼼꼼이 기록했습니다.", "업무를 꼼꼼히 살피고 꼼꼼히 기록했습니다."),
    ("📝 꼼꼼이 “원문 꼼꼼이” 확인하고 틈틈히 기록했습니다.", "📝 꼼꼼히 “원문 꼼꼼이” 확인하고 틈틈이 기록했습니다."),
    ("자세한 내용은 https://example.org/a 를 확인하고 틈틈히 공부했습니다.", "자세한 내용은 https://example.org/a 를 확인하고 틈틈이 공부했습니다."),
    ("제품명 꼼꼼이 앱으로 틈틈히 확인했습니다.", "제품명 꼼꼼이 앱으로 틈틈이 확인했습니다.", ["꼼꼼이"]),
    ("꼼꼼이 검토하고 " + "팀원들과 협업하며 자료를 정리하고 " * 12 + "틈틈히 공부했습니다.", "꼼꼼히 검토하고 " + "팀원들과 협업하며 자료를 정리하고 " * 12 + "틈틈이 공부했습니다."),
    ("보고서을 작성했습니다.", "보고서를 작성했습니다."),
    ("자료 를 검토했습니다.", "자료를 검토했습니다."),
    ("회사은 성장했습니다.", "회사는 성장했습니다."),
]
CLEAN = [
    "저는 고객과 소통하며 팀원과 함께 일했습니다.",
    "동료와 프로젝트를 성공적으로 마무리했습니다.",
    "상품의 금새를 알아보았습니다.",
    "이 도구로써 문제를 해결했습니다.",
    "더 나은 서비스를 만드는 개발자입니다.",
    "그만큼 중요합니다.",
    "아이를 안고 걸었습니다.",
    "먹을수록 좋습니다.",
    "성과급을 받았습니다.",
    "그리고 이 문제를 해결했습니다.",
    "기온이 낮으면 물이 얼 수 있습니다.",
    "직접 지은 집입니다.",
    "매출이 30% 늘었습니다.",
    "자료를 꼼꼼히 검토했습니다.",
    "기록을 남기지 않았습니다.",
    "“팀원으로써 꼼꼼이”",
    "아이가 금새를 물었다.",
    "담당자로서 의견을 주고받았습니다.",
    "주소는 mail@example.org 입니다.",
    "올해 가을에 마을을 방문했습니다.",
    "저는 팀원으로서 맡은 바 책임을 다했습니다.",
    "지원자로서 제 강점을 소개하겠습니다.",
    "데이터 분석을 통해 고객의 요구를 정확하게 이해했습니다.",
    "다양한 사람들과 소통하며 어려운 문제를 해결했습니다.",
    "대학 시절 프로젝트에서 팀장을 맡아 일정과 예산을 관리했습니다.",
    "입사 후에는 서비스 품질을 높이는 데 기여하겠습니다.",
    "마케팅 분야에서 전문성을 키우기 위해 꾸준히 공부하고 있습니다.",
    "저는 사람들의 이야기를 듣는 것을 좋아합니다.",
    "의견이 다를 때에는 서로의 입장을 이해하려고 노력합니다.",
    "이 경험을 통해 협업의 중요성을 깨달았습니다.",
    "업무를 수행하는 과정에서 책임감과 성실함을 길렀습니다.",
    "신입 사원으로서 새로운 일에 도전하는 것을 두려워하지 않습니다.",
    "저는 회사의 비전과 목표에 공감합니다.",
    "그 결과 업무 시간을 약 30% 줄일 수 있었습니다.",
    "저는 끈기와 열정을 바탕으로 새로운 가치를 만들겠습니다.",
    "저는 보고서를 작성할 때마다 근거를 확인합니다.",
    "실패를 발판으로 삼아 더 나은 결과를 만들었습니다.",
    "새로운 환경에서도 금세 적응했습니다.",
    "모든 작업은 사전에 협의한 절차에 따라 진행했습니다.",
    "담당자와 주고받은 이메일의 내용을 공유했습니다.",
    "집에서 강아지 안고 산책을 나갔습니다.",
    "매일 틈틈이 시간을 내어 영어를 공부했습니다.",
    "어릴 때부터 여러 분야에 관심이 있었습니다.",
    "일을 시작하기 전에 해야 할 일을 정리합니다.",
    "팀원이 한 명 더 필요합니다.",
    "제품의 특성과 사용자의 반응을 살펴보았습니다.",
    "한 걸음씩 성장하고 있습니다.",
    "교내 동아리에서 동료와 의견을 주고받았습니다.",
    "오류가 발생하지 않도록 자료를 검토했습니다.",
    "매일 조금씩 연습해서 어려움을 극복했습니다.",
    "개인정보가 포함된 문서는 외부에 전송하지 않습니다.",
    "소통을 위한 도구로써 컴퓨터를 활용했습니다.",
    "오늘의 금새는 어제와 같습니다.",
    "현장에서 보고 들은 내용을 사실대로 기록했습니다.",
    "확인한 뒤 다시 연락을 드리겠습니다.",
    "제품이 잘 팔리는 이유가 궁금했습니다.",
    "문제점과 개선 방안을 함께 정리해 제출했습니다.",
    "이메일은 qa@example.org 이며 연락처는 010-0000-0000입니다.",
    "회의록에는 “개선이 필요하다.”라고 적혀 있었습니다.",
    "산책하면서 아름다운 노을을 보았습니다.",
]


def measure(group, cases):
    exact = 0
    for i, (source, target, *required) in enumerate(cases, 1):
        result = review(source, "resume", False, required[0] if required else [], neural_mode="standard")
        if not result["release_id"] or any(w.startswith("neural_stage_unavailable") for w in result.get("warnings", [])):
            raise RuntimeError("Full correction release is required for the benchmark")
        if compose(source, result["edits"])[0] == target:
            exact += 1
        else:
            print(group, i, result["neural_execution"]["rejection_counts"])
    print(group, "exact", exact, "/", len(cases))


if __name__ == "__main__":
    cfg = active_models()
    load_models(cfg["gap_id"])
    print(cfg["gap_id"], cfg["release_id"])
    start = perf_counter()
    measure("errors", ERRORS)
    measure("clean", [(s, s) for s in CLEAN])
    print("seconds", round(perf_counter() - start, 2))
