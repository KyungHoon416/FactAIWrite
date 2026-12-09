"""Real frozen generator integration and injected adversarial/failure checks."""
import importlib
import threading
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
service = importlib.import_module("web_starter.app")
from web_starter import generation

SOURCE = "자료를 검토해서 전달했습니다."
CANDIDATE = "자료를 검토해 전달했습니다."


# Document intake is retired at the gateway (web_starter/security.py) and answers
# 410 in production. These tests exercise the retired handlers *below* that block
# (gateway checks, engine, neural, storage), so the intake check is disabled for
# this module only. Production code has no switch for it; the block itself is
# tested in qa/test_document_intake_retired.py and qa/test_retired_intake_emulator.py.
from unittest.mock import patch as _retired_patch  # noqa: E402
_LEGACY_PIPELINE = _retired_patch("web_starter.security.retired_intake", return_value=False)


def setUpModule():
    _LEGACY_PIPELINE.start()


def tearDownModule():
    _LEGACY_PIPELINE.stop()


class GenerationIntegration(unittest.TestCase):
    def setUp(self):
        self.app = service.create_app()
        self.client = TestClient(self.app)
        self.req = {"text": SOURCE, "genre": "general", "generation_mode": "suggest"}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def review(self, req=None):
        response = self.client.post("/api/review", json=req or self.req)
        self.assertEqual(response.status_code, 200, response.text)
        service.ReviewResponse.model_validate(response.json())
        return response.json()

    def apply(self, report, ids, req=None):
        return self.client.post("/api/accept", json={**(req or self.req),
                                "source_sha256": report["source_sha256"], "selected_ids": ids})

    def test_real_frozen_model_adds_new_unselected_proposal_and_accepts(self):
        off = self.review({**self.req, "generation_mode": "off"})
        self.assertEqual(off["edits"], [])
        report = self.review()
        self.assertEqual(report["generation"]["suggested"], 1)
        self.assertEqual(report["generation"]["status"], "complete")
        self.assertEqual(report["preview"], SOURCE)
        self.assertEqual(report["output"], SOURCE)
        edit = report["edits"][0]
        self.assertEqual(edit["replacement"], CANDIDATE)
        self.assertEqual(edit["source"], "generator")
        self.assertFalse(edit["default_selected"])
        self.assertTrue(edit["requires_human_review"])
        self.assertIsNone(edit["preview_start"])
        self.assertIsNone(edit["preview_end"])
        self.assertFalse(report["semantic_equivalence_verified"])
        empty = self.apply(report, []).json()
        self.assertEqual(empty["output"], SOURCE)
        self.assertFalse(empty["applied"])
        accepted = self.apply(report, [edit["id"]])
        self.assertEqual(accepted.status_code, 200, accepted.text)
        result = accepted.json()
        service.AcceptResponse.model_validate(result)
        self.assertEqual(result["output"], CANDIDATE)
        self.assertTrue(result["applied"])
        self.assertTrue(all(result["checks"].values()))
        mapped = result["edits"][0]
        self.assertEqual(result["output"][mapped["preview_start"]:mapped["preview_end"]], CANDIDATE)

    def test_real_rule_and_generation_apply_together_with_unicode(self):
        req = {**self.req, "text": "😀\n" + SOURCE + " 실무 경험을 축적했습니다.", "genre": "resume"}
        report = self.review(req)
        proposals = [e for e in report["edits"] if e["source"] == "generator"]
        rules = [e for e in report["edits"] if e["source"] == "rule"]
        self.assertEqual(len(proposals), 1)
        self.assertEqual(len(rules), 1)
        self.assertEqual(report["preview"], "😀\n" + SOURCE + " 실무 경험을 쌓았습니다.")
        for edit in report["edits"]:
            self.assertEqual(req["text"][edit["start"]:edit["end"]], edit["original"])
        result = self.apply(report, [e["id"] for e in report["edits"]], req)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["output"], "😀\n" + CANDIDATE + " 실무 경험을 쌓았습니다.")
        self.assertTrue(all(result.json()["checks"].values()))

    def test_off_does_not_call_or_require_generator(self):
        with patch.object(generation, "model_digest", side_effect=AssertionError("should not load")):
            report = self.review({**self.req, "generation_mode": "off"})
        self.assertEqual(report["generation"]["status"], "disabled")

    def test_actual_generator_behavior_is_deterministic_for_revalidation(self):
        a, b = self.review(), self.review()
        self.assertEqual([(e["id"], e["replacement"]) for e in a["edits"]],
                         [(e["id"], e["replacement"]) for e in b["edits"]])

    def test_duplicate_rule_result_is_suppressed(self):
        req = {**self.req, "text": "자료를 검토하여 전달했습니다."}
        with patch.object(generation.RUNNER, "run", return_value={"terminated": True, "candidate": CANDIDATE}):
            report = self.review(req)
        self.assertEqual(report["generation"]["suggested"], 0)
        self.assertEqual(report["generation"]["rejection_counts"].get("duplicate_rule"), 1)
        self.assertEqual([e["source"] for e in report["edits"]], ["rule"])

    def test_overlapping_rule_and_generator_cannot_both_be_accepted(self):
        req = {**self.req, "text": "자료를 검토하여 전달했습니다."}
        with patch.object(generation.RUNNER, "run", return_value={"terminated": True, "candidate": SOURCE}):
            report = self.review(req)
            self.assertEqual({e["source"] for e in report["edits"]}, {"rule", "generator"})
            overlap = self.apply(report, [e["id"] for e in report["edits"]], req)
            self.assertEqual(overlap.status_code, 422)
            generated = next(e for e in report["edits"] if e["source"] == "generator")
            only_one = self.apply(report, [generated["id"]], req)
            self.assertEqual(only_one.status_code, 200)
            self.assertEqual(only_one.json()["output"], SOURCE)

    def test_options_and_version_and_model_digest_bind_every_edit_id(self):
        req = {**self.req, "text": "자료를 검토하여 전달했습니다."}
        off = self.review({**req, "generation_mode": "off"})
        with patch.object(generation.RUNNER, "run", return_value={"terminated": True, "candidate": req["text"]}):
            report = self.review(req)
            rule_id = report["edits"][0]["id"]
            self.assertNotEqual(rule_id, off["edits"][0]["id"])
            self.assertEqual(self.apply(report, [rule_id], {**req, "generation_mode": "off"}).status_code, 422)
            self.assertEqual(self.apply(off, [off["edits"][0]["id"]], req).status_code, 422)
            self.assertEqual(self.apply(report, [rule_id], {**req, "allow_structure": True}).status_code, 422)
            with patch.object(service, "SERVICE_VERSION", "changed"):
                self.assertEqual(self.apply(report, [rule_id], req).status_code, 422)
            with patch.object(generation, "model_digest", return_value="a" * 64):
                self.assertEqual(self.apply(report, [rule_id], req).status_code, 422)

    def test_stale_source_unknown_and_duplicate_ids_fail(self):
        report = self.review()
        ident = report["edits"][0]["id"]
        self.assertEqual(self.apply(report, [ident], {**self.req, "text": SOURCE + " 변경"}).status_code, 422)
        self.assertEqual(self.apply(report, ["a" * 24]).status_code, 422)
        self.assertEqual(self.apply(report, [ident, ident]).status_code, 422)

    def test_required_risk_quote_and_long_units_never_reach_generator(self):
        for req in ({**self.req, "required": ["자료"]},
                    {**self.req, "text": '"' + SOURCE + '"'},
                    {**self.req, "text": "자료를 검토하지 않았습니다."},
                    {**self.req, "text": "계약 조건을 검토했습니다."},
                    {**self.req, "text": "가" * 181 + "."}):
            with patch.object(generation.RUNNER, "run", side_effect=AssertionError("should skip")) as runner:
                report = self.review(req)
            self.assertEqual(runner.call_count, 0)
            self.assertEqual(report["generation"]["suggested"], 0)
            self.assertGreater(report["generation"]["skipped"], 0)

    def test_unit_call_limit_is_bounded(self):
        req = {**self.req, "text": " ".join([SOURCE] * 13)}
        with patch.object(generation.RUNNER, "run", return_value={"terminated": True, "candidate": CANDIDATE}) as runner:
            report = self.review(req)
        self.assertEqual(runner.call_count, 12)
        self.assertEqual(report["generation"]["status"], "partial")
        self.assertEqual(report["generation"]["skip_counts"].get("call_limit"), 1)

    def test_model_error_and_timeout_preserve_rule_preview(self):
        req = {**self.req, "text": "자료를 검토하여 전달했습니다."}
        for error, status in ((generation.GenerationUnavailable("model_unavailable"), "unavailable"),
                              (generation.GenerationTimedOut("timeout"), "budget_exceeded")):
            with patch.object(generation.RUNNER, "run", side_effect=error):
                report = self.review(req)
            self.assertEqual(report["generation"]["status"], status)
            self.assertEqual(report["preview"], CANDIDATE)
            self.assertEqual([e["source"] for e in report["edits"]], ["rule"])
        with patch.object(generation, "model_digest", side_effect=OSError("private exception")):
            report = self.review(req)
        self.assertEqual(report["generation"]["status"], "unavailable")
        self.assertNotIn("private exception", str(report))
        self.assertEqual(report["preview"], CANDIDATE)

    def test_unavailable_generation_accept_is_503_without_committing(self):
        report = self.review()
        with patch.object(generation.RUNNER, "run", side_effect=generation.GenerationTimedOut("timeout")):
            response = self.apply(report, [report["edits"][0]["id"]])
        self.assertEqual(response.status_code, 503)
        self.assertEqual(set(response.json()), {"detail"})
        self.assertIn("생성 제안", response.json()["detail"])

    def test_known_rule_can_still_be_accepted_when_generator_unavailable(self):
        req = {**self.req, "text": "자료를 검토하여 전달했습니다."}
        report = self.review(req)
        ident = next(e["id"] for e in report["edits"] if e["source"] == "rule")
        with patch.object(generation.RUNNER, "run", side_effect=generation.GenerationUnavailable("busy")):
            response = self.apply(report, [ident], req)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["output"], CANDIDATE)

    def test_invalid_raw_output_never_leaks_or_creates_proposal(self):
        for raw in ({"terminated": False, "candidate": "PRIVATE_REJECTED_MARKER"},
                    {"terminated": True, "candidate": "PRIVATE_REJECTED_MARKER"},
                    {"terminated": True, "candidate": ""},
                    {"terminated": True, "candidate": SOURCE},
                    {"terminated": True, "candidate": "\ud800"}):
            with patch.object(generation.RUNNER, "run", return_value=raw):
                report = self.review()
            self.assertEqual(report["generation"]["suggested"], 0)
            self.assertNotIn("PRIVATE_REJECTED_MARKER", str(report))


class GenerationGuards(unittest.TestCase):
    def test_known_bad_actual_outputs_and_injected_changes_are_rejected(self):
        examples = [
            ("문서를 검토하고 자료를 정리했습니다.", "문서를 검토했습니다."),
            ("담당자는 문서를 신속하게 확인했습니다.", "담당자는 문서를 확인했습니다."),
            ("현장 경험을 축적했습니다.", "현장 경험을 쌓았습니다했습니다."),
            ("결과를 확인한후 전달했습니다.", "결과를 확인한후 검토해했습니다."),
            ("업무를 수행하고 있습니다.", "업무를 수행하고 수 있습니다."),
            ("오류를 수정하고 결과를 확인했습니다.", "오류를 수정 결과를 확인했습니다."),
            ("자료를 3건 검토했습니다.", "자료를 4건 검토했습니다."),
            ("자료를 검토했습니다.", "자료를 검토하지 않았습니다."),
            ("자료를 검토했습니다.", "모든 자료를 검토했습니다."),
            ("자료를 검토했습니다.", "자료를 검토하겠습니다."),
            ("자료를 검토했습니다.", "자료가 검토했습니다."),
            ("자료를 검토해서 전달했습니다.", "자료를 검토해서 검토해서 전달했습니다."),
            ("자료를 확인후 전달했습니다.", "자료를 확인해 전달했습니다."),
            ("😀 자료를 검토해서 전달했습니다.", "자료를 검토해 전달했습니다."),
            ("자료를 검토해서 전달했습니다.", "자료를 검토해 전달했습니다"),
        ]
        for source, target in examples:
            with self.subTest(source=source, target=target):
                checks, reason, _ = generation.candidate_checks(source, target, [], False)
                self.assertIsNone(checks)
                self.assertIsNotNone(reason)

    def test_structure_off_blocks_reorder_and_sentence_boundaries(self):
        for target in ("자료를 전달하고 검토했습니다.", "자료를 검토했습니다. 전달했습니다."):
            checks, reason, _ = generation.candidate_checks("자료를 검토하고 전달했습니다.", target, [], False)
            self.assertIsNone(checks)
            self.assertIsNotNone(reason)

    def test_real_new_candidate_passes_limited_checks_without_semantic_claim(self):
        checks, reason, structure = generation.candidate_checks(SOURCE, CANDIDATE, [], False)
        self.assertIsNone(reason)
        self.assertFalse(structure)
        self.assertTrue(all(checks.values()))

    def test_generator_timeout_keeps_single_worker_slot_until_done(self):
        runner = generation.GeneratorRunner()
        release = threading.Event()
        started = threading.Event()
        class Fake:
            def generate(self, text):
                started.set()
                release.wait(2)
                return {"terminated": True, "candidate": text}
        try:
            with patch.object(generation, "load_generator", return_value=Fake()):
                with self.assertRaises(generation.GenerationTimedOut):
                    runner.run(SOURCE, "test", .01)
                self.assertTrue(started.is_set())
                with self.assertRaises(generation.GenerationUnavailable):
                    runner.run(SOURCE, "test", .01)
                release.set()
                for _ in range(50):
                    if runner.slot.acquire(blocking=False):
                        runner.slot.release()
                        break
                    time.sleep(.002)
                self.assertEqual(runner.run(SOURCE, "test", .5)["candidate"], SOURCE)
        finally:
            release.set()
            runner.executor.shutdown(wait=True)


if __name__ == "__main__":
    unittest.main()
