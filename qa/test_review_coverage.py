"""Synthetic checks for coverage, review safety and per-request counts."""
import importlib
import json
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from hwt_orchestrator import orchestrator as orch
from hwt_orchestrator.validators import contextual_edits, verify_correction

service = importlib.import_module("web_starter.app")


def editor(fn):
    return SimpleNamespace(generate=lambda text: {"candidate": fn(text)})


class ReviewCoverage(unittest.TestCase):
    def setUp(self):
        identity = lambda text: text
        self.models = {
            "gap_editor": editor(identity),
            "attention_editor_v23": editor(identity),
            "edit_router_v32": SimpleNamespace(predict=lambda text: {"grammar": 0., "identity": 1.}),
            "semantic_pair_v24": SimpleNamespace(scores=lambda a, b: {"changed": 0.01}),
            "editorial_rank_v50": SimpleNamespace(score=lambda a, b, genre: 0.8),
        }

    def review(self, text, required=()):
        cfg = {"release_id": "test", "gap_id": "gap_editor:test"}
        loaded = {"models": self.models, "parameters": {k: 1 for k in self.models}}
        with patch.object(orch, "active_models", return_value=cfg), patch.object(orch, "load_models", return_value=loaded), \
                patch.object(orch, "neural_default_selected", return_value=False):
            report = service.review(text, "resume", False, list(required), neural_mode="standard")
        self.assertEqual(report["release_id"], "test", report.get("warnings"))
        ex = report["neural_execution"]
        c = ex["coverage"]
        self.assertEqual(c["candidates"], c["duplicates"] + c["rejected"] + c["accepted"])
        self.assertEqual(c["rejected"], sum(ex["rejection_counts"].values()))
        self.assertNotIn(text, json.dumps(ex, ensure_ascii=False))
        return report, ex, c

    def test_parallel_despite_zero_router_signal_and_merge(self):
        # A serial or gated implementation times out at the barrier.
        barrier = threading.Barrier(2, timeout=3)

        def first(s):
            barrier.wait()
            return s.replace("보고서을", "보고서를").replace("자료 를", "자료를")

        def second(s):
            barrier.wait()
            return s.replace("보고서을", "보고서를").replace("확인할때", "확인할 때")

        self.models.update(gap_editor=editor(first), attention_editor_v23=editor(second))
        r, ex, c = self.review("보고서을 확인할때 자료 를 살폈습니다.")
        self.assertEqual(c["accepted"], 3)
        self.assertEqual(c["duplicates"], 2)
        self.assertEqual([e["replacement"] for e in r["edits"]], ["보고서를", "확인할 때", "자료를"])
        self.assertEqual(len(r["edits"][0]["models"]), 2)
        self.assertEqual(ex["parameters_invoked"], 5)
        self.assertTrue(all(not e["default_selected"] for e in r["edits"]))

    def test_raw_inference_on_copy_path_and_no_fake_comparison(self):
        calls = []
        self.models["attention_editor_v23"] = SimpleNamespace(
            generate=lambda s: {"model_scored": False, "candidate": s},
            raw=lambda s: calls.append(s) or s)
        r, ex, c = self.review("깨끗한 문장입니다. 둘째 문장입니다.")
        self.assertEqual(len(calls), 2)
        self.assertFalse(r["edits"])
        self.assertEqual(c["candidates"], 0)
        self.assertEqual(ex["parameters_invoked"], 3)
        self.assertEqual({m["calls"] for m in ex["models_invoked"]}, {2})
        self.assertEqual(sum(m["reason"] == "no_verified_candidates" for m in ex["models_not_invoked"]), 2)

    def test_catch_individual_errors_protect_offsets_and_reverify(self):
        from clre.document_editor import compose
        text = ("😀 꼼꼼이 검토하고 “꼼꼼이 검토” 후 " + "자료를 확인하고 " * 45 +
                "틈틈히 기록했습니다.\r\nhttps://example.org/a (꼼꼼이) 앱이름 꼼꼼이 끝.")
        required = ["앱이름 꼼꼼이", "이름 꼼꼼이"]
        segments = []
        self.models["gap_editor"] = editor(lambda s: segments.append(s) or s)
        r, ex, c = self.review(text, required)
        self.assertGreater(c["segments"], 3)
        self.assertEqual(c["protected_spans"], 4)
        self.assertTrue(all(len(s) <= 180 and not any(t in s for t in ["https", "앱이름", "“", "(", "\r", "\n"])
                            for s in segments))
        self.assertEqual(c["accepted"], 2)
        self.assertEqual([e["source"] for e in r["edits"]], ["rule", "rule"])
        self.assertEqual(compose(text, r["edits"])[0], text.replace("꼼꼼이", "꼼꼼히", 1).replace("틈틈히", "틈틈이"))
        ids = [e["id"] for e in r["edits"]]
        self.assertTrue(orch.reverify_selection(r, ids))
        r["edits"][0]["replacement"] = "새로운 문구"
        self.assertFalse(orch.reverify_selection(r, ids))

    def test_unmatched_delimiter_and_fully_protected(self):
        for text, required in [("“꼼꼼이 검토하고 틈틈히 기록했습니다.", []),
                               ("꼼꼼이 꼼꼼이", ["꼼꼼이"]), ("(틈틈히 기록했습니다.)", [])]:
            with self.subTest(text=text):
                r, ex, c = self.review(text, required)
                self.assertFalse(r["edits"])
                self.assertFalse(c["segments"])
                self.assertFalse(ex["models_invoked"])

    def test_semantic_guard_and_independent_spans(self):
        self.models["semantic_pair_v24"].scores = lambda a, b: {"changed": 0.5 if "금세" in b else 0.1}
        r, ex, c = self.review("꼼꼼이 검토하고 금새 끝냈습니다.")
        self.assertEqual([e["replacement"] for e in r["edits"]], ["꼼꼼히"])
        self.assertEqual(ex["rejection_counts"], {"semantic_change": 1})

    def test_one_failed_specialist_does_not_hide_other_results_or_leak_errors(self):
        def failed(s):
            raise ValueError(s)

        self.models["gap_editor"] = editor(failed)
        self.models["attention_editor_v23"] = editor(lambda s: s.replace("보고서을", "보고서를"))
        r, ex, c = self.review("보고서을 작성했습니다.")
        self.assertEqual(c["model_errors"], {"gap_editor": 1})
        self.assertEqual(c["accepted"], 1)
        self.assertIn("neural_stage_unavailable:partial", r["warnings"])
        self.assertNotIn("gap_editor:test", [m["model_id"] for m in ex["models_invoked"]])

    def test_context_rules_and_near_misses(self):
        for wrong, right in [("틈틈히 공부", "틈틈이 공부"), ("팀원으로써 노력", "팀원으로서 노력"),
                             ("금새 끝냈다", "금세 끝냈다"), ("의견을 주고 받았다", "의견을 주고받았다"),
                             ("하지않고", "하지 않고"), ("꼼꼼이 꼼꼼이", "꼼꼼히 꼼꼼이")]:
            self.assertTrue(verify_correction(wrong, right)["ok"], wrong)
        for text in ["도구로써 사용했다", "금새를 물었다", "강아지 안고", "먹을수록", "“꼼꼼이”", "그때",
                     "꼼꼼이벤트", "주고 받은 것", "자료를 전달할 때", "틈틈이", "상품의 금새 조사"]:
            self.assertEqual(list(contextual_edits(text)), [], text)
        for src, target in [("강아지 안고", "강아지 않고"), ("꼼꼼이", "꼼꼼가"),
                            ("도구로써", "도구로서"), ("금새를 물었다", "금세를 물었다")]:
            self.assertFalse(verify_correction(src, target)["ok"], src)

    def test_every_candidate_visible_without_automatic_extra_edits(self):
        self.models["gap_editor"] = editor(lambda s: s.replace("실무경험을", "실무 경험을")
                                          .replace("보고서을", "보고서를").replace("개발자", "개발차"))
        r, ex, c = self.review("😀 개발자 실무경험을 더 쌓고 보고서을 냅니다.")
        self.assertEqual([e["replacement"] for e in r["edits"]], ["보고서를"])
        extra = r["review_candidates"]
        self.assertEqual(len(extra), c["rejected"])
        self.assertEqual([(e["original"], e["selectable"]) for e in extra], [("개발자", False), ("실무경험을", True)])
        self.assertEqual(extra[1]["safety"], "verified")
        for row in extra:
            self.assertNotIn("id", row)
            self.assertEqual(r["original"][row["start"]:row["end"]], row["original"])
            self.assertNotIn(row["original"], str(ex))
            self.assertNotIn(row["replacement"], str(orch.stats()))
        self.assertEqual(r["preview"], r["original"])
        self.assertEqual(service.ReviewResponse.model_validate(r).review_candidates[1].replacement, "실무 경험을")

    def test_unsafe_model_output_and_semantics_are_view_only(self):
        self.models["gap_editor"] = editor(lambda s: s.replace("돈을", "빚을").replace("42", "43")
                                          .replace("실무경험을", "실무 경험을"))
        for score in (0.5, float("nan"), -1, None):
            self.models["semantic_pair_v24"].scores = lambda a, b: {"changed": score}
            r, ex, c = self.review("42 만원 돈을 쓰고 실무경험을 쌓았습니다.")
            self.assertEqual(c["rejected"], len(r["review_candidates"]))
            self.assertTrue(all(not row["selectable"] for row in r["review_candidates"]))
            self.assertEqual(r["edits"], [])

    def test_overlap_and_newly_created_protected_term_cannot_be_selected(self):
        self.models["gap_editor"] = editor(lambda s: s.replace("실무경험을", "실무 경험을"))
        r, _, _ = self.review("실무경험을 쌓았습니다. 실무 경험을 배웠습니다.", ["실무 경험"])
        self.assertFalse(r["review_candidates"][0]["selectable"])
        self.assertEqual(r["review_candidates"][0]["safety"], "document_checks")
        r, _, _ = self.review("실무경험을 쌓았습니다.", ["실무경험"])
        self.assertEqual(r["review_candidates"], [])

    def test_non_licensed_deletion_split_and_unavailable_model_are_locked(self):
        self.models["gap_editor"] = editor(lambda s: s.replace("안전", "위험"))
        with patch.object(orch, "span_edits", return_value=None):
            r, _, _ = self.review("안전 점검 중입니다.")
        self.assertEqual(r["review_candidates"][0]["reason"], "span_split")
        self.assertFalse(r["review_candidates"][0]["selectable"])
        self.models["gap_editor"] = editor(lambda s: s.replace("역활", "역할"))
        self.models["semantic_pair_v24"].scores = lambda a, b: 1 / 0
        r, _, _ = self.review("역활을 담당했습니다.")
        self.assertFalse(r["review_candidates"][0]["selectable"])
        self.assertEqual(r["review_candidates"][0]["reason"], "model_error")

    def test_same_profile_different_rules_and_no_fact_changes(self):
        cfg = {"release_id": "test", "gap_id": "gap_editor:test"}
        loaded = {"models": self.models, "parameters": {k: 1 for k in self.models}}
        with patch.object(orch, "active_models", return_value=cfg), patch.object(orch, "load_models", return_value=loaded):
            for profile, label, source, target in [
                    ("resume", "자기소개서", "저는 개인적으로 배웠습니다.", "저는"),
                    ("general", "일반 문서", "사전에 미리 검토했습니다.", "미리"),
                    ("academic", "학술 문서", "분석을 실시하였다.", "분석하였다"),
                    ("business", "업무 문서", "공유를 드리겠습니다.", "공유하겠습니다"),
                    ("cv", "이력서", "담당 업무는 개발 업무입니다.", "담당 업무는 개발"),
                    ("report", "보고서", "조사 결과에 의하면 32명입니다.", "조사 결과에 따르면")]:
                r = service.review(source, profile, False, [], neural_mode="standard")
                self.assertEqual(r["writing_notes"]["profile"], label)
                self.assertEqual(r["edits"][0]["replacement"], target)
                self.assertTrue(orch.reverify_selection(r, [r["edits"][0]["id"]]))
                self.assertEqual(r["original"], source)
                self.assertTrue(all(r["edits"][0]["checks"].values()))
            r = service.review("저는 개인적으로 배웠습니다.", "academic", False, [], neural_mode="standard")
            self.assertFalse(r["edits"])
            self.assertFalse(r["review_candidates"])

    def test_style_candidates_never_escape_semantic_or_protection_checks(self):
        self.models["semantic_pair_v24"].scores = lambda a, b: {"changed": 0.99}
        r, _, c = self.review("“사전에 미리” 검토하고 저의 강점을 살펴봤습니다. 사전에 미리 준비했습니다.", ["저의 강점"])
        self.assertFalse(r["edits"])
        self.assertEqual(len(r["review_candidates"]), 1)
        self.assertEqual(c["rejected"], 1)
        self.assertEqual(r["review_candidates"][0]["reason"], "semantic_change")
        self.assertFalse(r["review_candidates"][0]["selectable"])

    def test_split_boundary_edit_is_unique_and_reversible(self):
        from clre.document_editor import compose
        text = ("자료 확인 " * 30)[:172].rstrip() + " 사전에 미리 확인했습니다."
        r, ex, c = self.review(text)
        self.assertGreaterEqual(c["segments"], 3)
        self.assertEqual(len(r["edits"]), 1)
        self.assertEqual(compose(text, r["edits"])[0], text.replace("사전에 미리", "미리"))
        self.assertTrue(orch.reverify_selection(r, [r["edits"][0]["id"]]))
        protected, _, _ = self.review(text, ["전에 미"])
        self.assertFalse(protected["edits"])

    def test_paragraph_notes_are_advisory_only(self):
        text = ("많은 경험을 통해 배웠습니다. 매우 정말 잘했습니다. 작업을 했습니다. 점검을 했습니다. "
                "작업을 했습니다. 담당자는 발표하겠습니다. 이유는 준비했기 때문입니다.\n\n"
                "따라서 문장을 검토했다. 그 결과 문제가 생겼다. “많은 경험” " + "중요한 과제를 통해 " * 14 + "마쳤다.")
        r, _, c = self.review(text)
        notes = r["writing_notes"]
        self.assertEqual(notes["paragraphs"], 2)
        self.assertGreater(notes["long_units"], 0)
        for kind in ["긴 문장", "수식어", "구체성", "주어와 서술어", "문장 반복", "종결 표현",
                     "반복 어휘", "문체 일관성", "시제", "연결어"]:
            self.assertIn(kind, notes["counts"])
        self.assertEqual(len(r["edits"]), 0)
        self.assertEqual(c["candidates"], 0)
        self.assertTrue(all(text[n["start"]:n["end"]] for n in notes["notes"]))
        self.assertEqual(notes["counts"]["구체성"], 1)
