"""Neural orchestrator: default off, verified corrections, honest execution records,
accept-time re-validation and tamper resistance. Synthetic text only."""
import importlib
import os
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
RETRAINED = ROOT / "model_store" / "gap_editor" / "r3" / "weights.pt"
TEXT = "보고서을 작성할때 자료 를 꼼꼼히 확인했습니다. 고객에게 결과를 공유했습니다."

service = importlib.import_module("web_starter.app")
orchestrator = importlib.import_module("hwt_orchestrator.orchestrator")
from hwt_orchestrator.validators import verify_correction  # noqa: E402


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


def reset_caches():
    orchestrator.reset_caches()


class Verifier(unittest.TestCase):
    CASES = [
        ("보고서을 작성했습니다.", "보고서를 작성했습니다.", True),
        ("재고 현황을 확인할수 있습니다.", "재고 현황을 확인할 수 있습니다.", True),
        ("증빙 자료 를 검토했습니다.", "증빙 자료를 검토했습니다.", True),
        ("승강기 수리가 완료됬습니다.", "승강기 수리가 완료됐습니다.", True),
        ("팀장은 직원에게 자료를 건넸습니다.", "팀장는 직원에게 자료를 건넸습니다.", False),
        ("기온이 낮으면 물이 얼 수 있습니다.", "기온이 낮면 물가 얼 수 있습니다.", False),
        ("담당자는 고객에게 전화를 걸었습니다.", "담당자는 고객에 게 전화를 걸었습니다.", False),
        ("학생은 도서관에서 책을 읽었습니다.", "학생은 도서관에 서책을 읽었습니다.", False),
        ("전문가로 일했습니다.", "전문이로 일했습니다.", False),
        ("마케팅 효과를 분석했습니다.", "마케팅 효와를 분석했습니다.", False),
        ("몇일 동안 작업했습니다.", "며칠일 동안 작업했습니다.", False),
        ("“할수 있다”라는 원문을 인용했습니다.", "“할 수 있다”라는 원문을 인용했습니다.", False),
        ("매출이 30% 늘었습니다.", "매출이 31% 늘었습니다.", False),
        # Real-document regression (2026-12-08): adjective forms are not particles.
        ("더 나은 서비스를 만드는 개발자입니다.", "더 나는 서비스를 만드는 개발자입니다.", False),
        ("더나은 서비스를 만듭니다.", "더나는 서비스를 만듭니다.", False),
        ("직접 지은 집입니다.", "직접 지는 집입니다.", False),
        ("앞으로 더 나을 것입니다.", "앞으로 더 나를 것입니다.", False),
        ("회사은 성장했습니다.", "회사는 성장했습니다.", True),
        # Real-document regression 2: particle-like syllables inside nouns and endings.
        ("완성도 높은 결과물을 추구합니다.", "완성도 높은 결과 물을 추구합니다.", False),
        ("성과급을 받았습니다.", "성과 급을 받았습니다.", False),
        ("놀이터에서 만났습니다.", "놀이 터에서 만났습니다.", False),
        ("공부하는데 시간이 걸렸습니다.", "공부하는 데 시간이 걸렸습니다.", False),
        ("먹을수록 좋습니다.", "먹을 수록 좋습니다.", False),
        ("그만큼 중요합니다.", "그 만큼 중요합니다.", False),
        ("그리고 이 문제를 해결했습니다.", "그리고이 문제를 해결했습니다.", False),
        ("자료를확인했습니다.", "자료를 확인했습니다.", True),
        ("먹을수 있습니다.", "먹을 수 있습니다.", True),
        # r4/r5 licenses: ending typos, ㅆ typed as ㅅ, 지않, repeated words.
        ("중요하다고 생각합니니다.", "중요하다고 생각합니다.", True),
        ("기술을 습득하고 있습니디.", "기술을 습득하고 있습니다.", True),
        ("업무를 수행하겠습나다.", "업무를 수행하겠습니다.", True),
        ("노력해 왔읍니다.", "노력해 왔습니다.", True),
        ("지원하게 되엇습니다.", "지원하게 되었습니다.", True),
        ("역량에 안주하지않고 노력합니다.", "역량에 안주하지 않고 노력합니다.", True),
        ("목표를 위해 노력 노력해 왔습니다.", "목표를 위해 노력해 왔습니다.", True),
        ("결과를 빼앗습니다.", "결과를 빼았습니다.", False),
        ("크게 웃습니다.", "크게 웄습니다.", False),
        ("팀원과 함께 일했습니다.", "팀원과 함께 일햇습니다.", False),
        ("문제 해결 능력입니다.", "문제 능력입니다.", False),
        ("문제가 없습니다.", "문제가 있습니다.", False),
    ]

    def test_cases(self):
        for src, cand, expected in self.CASES:
            with self.subTest(src=src, cand=cand):
                self.assertEqual(verify_correction(src, cand)["ok"], expected)

    def test_span_split_round_trip(self):
        src, cand = "보고서을 작성할때 자료 를 확인했습니다.", "보고서를 작성할 때 자료를 확인했습니다."
        spans = orchestrator.span_edits(src, cand)
        self.assertEqual([src[a:b] for a, b, _ in spans], ["보고서을", "작성할때", "자료 를"])
        self.assertEqual([r for _, _, r in spans], ["보고서를", "작성할 때", "자료를"])


class DefaultOff(unittest.TestCase):
    def setUp(self):
        os.environ.pop("HWT_NEURAL_MODE", None)
        reset_caches()
        self.app = service.create_app(); self.client = TestClient(self.app)

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_default_is_off_and_reports_no_neural_stage(self):
        self.assertEqual(self.client.get("/api/health").json()["neural_mode"], "off")
        report = self.client.post("/api/review", json={"text": TEXT}).json()
        self.assertEqual(report["neural_mode"], "off")
        self.assertFalse([e for e in report["edits"] if e["source"] == "neural"])
        names = [m["model_id"] for m in report["neural_execution"]["models_not_invoked"]]
        self.assertIn("neural_orchestrator", names)
        self.assertIn("style_generator_v50", names)
        # With generation on but neural off, the generator still appears as invoked.
        gen = self.client.post("/api/review", json={"text": TEXT, "generation_mode": "suggest"}).json()
        if gen["generation"]["attempted"]:
            ids = [m["model_id"] for m in gen["neural_execution"]["models_invoked"]]
            self.assertIn("style_generator_v50", ids)
        self.assertIsNone(report["release_id"])


@unittest.skipUnless(RETRAINED.exists(), "retrained gap_editor:r3 not present")
class StandardMode(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["HWT_GAP_VERSION"] = "gap_editor:r3"
        reset_caches()

    @classmethod
    def tearDownClass(cls):
        os.environ.pop("HWT_GAP_VERSION", None)
        reset_caches()

    def setUp(self):
        self.app = service.create_app(); self.client = TestClient(self.app)
        self.req = {"text": TEXT, "genre": "resume", "neural_mode": "standard"}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def review(self):
        response = self.client.post("/api/review", json=self.req)
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json()
        service.ReviewResponse.model_validate(report)
        return report

    def test_neural_edits_are_offered_unselected_by_default(self):
        report = self.review()
        neural = [e for e in report["edits"] if e["source"] == "neural"]
        self.assertTrue(neural)
        # Preview = rule defaults only; neural corrections wait for an explicit choice.
        self.assertNotIn("보고서를", report["preview"])
        self.assertTrue(report["preview"].startswith("보고서을 작성할때"))
        for e in report["edits"]:
            self.assertEqual(TEXT[e["start"]:e["end"]], e["original"])
            if e["default_selected"] and e["preview_start"] is not None:
                self.assertEqual(report["preview"][e["preview_start"]:e["preview_end"]], e["replacement"])
        for e in neural:
            self.assertFalse(e["default_selected"])
            self.assertIsNone(e["preview_start"]); self.assertIsNone(e["preview_end"])
            self.assertRegex(e["id"], r"^[0-9a-f]{24}$")
            self.assertIn(e["edit_type"], ("spacing", "spelling", "particle"))
            self.assertTrue(e["requires_human_review"])

    def test_default_selected_switch_puts_neural_edits_in_preview(self):
        os.environ["HWT_NEURAL_DEFAULT_SELECTED"] = "1"
        try:
            report = self.review()
        finally:
            os.environ.pop("HWT_NEURAL_DEFAULT_SELECTED", None)
        neural = [e for e in report["edits"] if e["source"] == "neural"]
        self.assertTrue(neural and all(e["default_selected"] for e in neural))
        self.assertIn("보고서를", report["preview"])
        for e in neural:
            self.assertEqual(report["preview"][e["preview_start"]:e["preview_end"]], e["replacement"])

    def test_execution_record_is_honest(self):
        ex = self.review()["neural_execution"]
        invoked = {m["model_id"]: m for m in ex["models_invoked"]}
        self.assertIn("edit_router_v32", invoked)
        self.assertIn("gap_editor:r3", invoked)
        self.assertTrue(all(m["calls"] > 0 for m in invoked.values()))
        # Each model's parameters counted once, however many calls it had.
        self.assertEqual(ex["parameters_invoked"], sum(m["parameters"] for m in invoked.values()))
        self.assertLessEqual(ex["parameters_invoked"], ex["parameters_loaded"] + 74313)
        self.assertEqual(len(invoked), len(ex["models_invoked"]))
        self.assertTrue(ex["release_id"])

    def test_generator_runs_are_recorded(self):
        # generation_mode=suggest runs style_generator_v50 outside the orchestrator;
        # it must still appear in the execution record with its real call count.
        self.req["generation_mode"] = "suggest"
        report = self.review()
        attempted = report["generation"]["attempted"]
        self.assertGreater(attempted, 0)
        ex = report["neural_execution"]
        invoked = {m["model_id"]: m for m in ex["models_invoked"]}
        self.assertEqual(invoked["style_generator_v50"]["calls"], attempted)
        self.assertEqual(invoked["style_generator_v50"]["parameters"], 143083)
        self.assertEqual(invoked["style_generator_v50"]["candidates_accepted"], report["generation"]["suggested"])
        self.assertIn("style_generator_v50", ex["models_loaded"])
        self.assertEqual(ex["parameters_invoked"], sum(m["parameters"] for m in invoked.values()))
        self.assertNotIn("style_generator_v50", [m["model_id"] for m in ex["models_not_invoked"]])

    def test_generator_off_is_listed_with_reason(self):
        ex = self.review()["neural_execution"]
        self.assertIn({"model_id": "style_generator_v50", "reason": "generation_mode_off"}, ex["models_not_invoked"])
        self.assertNotIn("style_generator_v50", [m["model_id"] for m in ex["models_invoked"]])

    def test_accept_revalidates_and_applies_selected_neural_edit(self):
        report = self.review()
        target = next(e for e in report["edits"] if e["source"] == "neural" and e["original"] == "보고서을")
        response = self.client.post("/api/accept", json={**self.req, "source_sha256": report["source_sha256"],
                                                         "selected_ids": [target["id"]]})
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["status"], "user_selected")
        self.assertTrue(result["output"].startswith("보고서를 작성할때"))
        self.assertEqual(result["release_id"], report["release_id"])

    def test_tampered_or_stale_selection_is_rejected(self):
        report = self.review()
        nid = next(e["id"] for e in report["edits"] if e["source"] == "neural")
        # Same ID against a different text: hash mismatch.
        bad = self.client.post("/api/accept", json={**self.req, "text": TEXT + " ", "source_sha256": report["source_sha256"],
                                                    "selected_ids": [nid]})
        self.assertEqual(bad.status_code, 422)
        # Neural ID replayed with neural mode off: the ID does not exist in that review.
        off = self.client.post("/api/accept", json={**self.req, "neural_mode": "off",
                                                    "source_sha256": report["source_sha256"], "selected_ids": [nid]})
        self.assertEqual(off.status_code, 422)
        # Forged ID.
        forged = self.client.post("/api/accept", json={**self.req, "source_sha256": report["source_sha256"],
                                                       "selected_ids": ["0" * 24]})
        self.assertEqual(forged.status_code, 422)

    def test_clean_text_gets_no_neural_edit(self):
        self.req["text"] = "팀장은 직원에게 자료를 건넸습니다. 학생은 도서관에서 책을 읽었습니다."
        report = self.review()
        self.assertFalse([e for e in report["edits"] if e["source"] == "neural"])

    def test_registry_rejects_unapproved_version(self):
        os.environ["HWT_GAP_VERSION"] = "gap_editor:r4"
        reset_caches()
        try:
            with self.assertRaises(ValueError):
                orchestrator.active_models()
        finally:
            os.environ["HWT_GAP_VERSION"] = "gap_editor:r3"
            reset_caches()


if __name__ == "__main__":
    unittest.main()


class ModelEndpoints(unittest.TestCase):
    def setUp(self):
        os.environ.pop("HWT_GAP_VERSION", None)
        reset_caches()
        self.app = service.create_app(); self.client = TestClient(self.app)

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_catalog_separates_inventory_from_use(self):
        body = self.client.get("/api/models").json()
        service.ModelsResponse.model_validate(body)
        self.assertGreaterEqual(body["inventory"]["weight_sets"], 33)
        roles = {m["model_id"]: m["runs_when"] for m in body["in_service"]}
        self.assertEqual(roles["editorial_rank_v50"], "always")
        self.assertEqual(roles[body["active"]["gap_editor"]], "neural_mode=standard")

    def test_status_counts_only(self):
        self.client.post("/api/review", json={"text": TEXT, "neural_mode": "standard"})
        body = self.client.get("/api/models/status").json()
        service.ModelStatusResponse.model_validate(body)
        self.assertGreaterEqual(body["stats"]["reviews"]["standard"], 1)
        self.assertNotIn(TEXT, str(body))


@unittest.skipUnless(RETRAINED.exists(), "retrained gap_editor:r3 not present")
class AdminReleases(unittest.TestCase):
    def setUp(self):
        import tempfile
        from qa.test_accounts import FakeBackend, HOST, ORIGIN
        from web_starter.accounts import build_router
        from web_starter.config import Deployment
        from hwt_orchestrator import releases
        os.environ.pop("HWT_GAP_VERSION", None)
        self.releases = releases
        self.backend = FakeBackend()
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}),
                                accounts=True)
        self.app = service.create_app(deployment=deployment, account_router=build_router(lambda: self.backend))
        # The app wired a Firestore store; use an isolated local file for the test.
        self.tmp = tempfile.TemporaryDirectory()
        releases.use_store(releases.LocalStore(Path(self.tmp.name) / "active_release.json"))
        reset_caches()
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        self.headers = {"host": HOST, "origin": ORIGIN}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)
        self.releases.use_store(self.releases.LocalStore())
        reset_caches()
        self.tmp.cleanup()

    def call(self, method, path, body=None, token="admin"):
        headers = {**self.headers, "authorization": "Bearer " + token}
        if method == "get":
            return self.client.get(path, headers=headers)
        return self.client.post(path, json=body or {}, headers=headers)

    def test_non_admin_is_refused(self):
        self.assertEqual(self.call("get", "/api/admin/models/versions", token="good").status_code, 403)
        body = {"version": "gap_editor:r3", "reason": "test", "confirm": True}
        self.assertEqual(self.call("post", "/api/admin/models/deploy", body, token="good").status_code, 403)

    def test_gate_and_presence_are_enforced(self):
        for version in ("gap_editor:r4", "gap_editor:r9", "evil/../path"):  # r4: over-editing gate failed
            r = self.call("post", "/api/admin/models/deploy", {"version": version, "reason": "test", "confirm": True})
            self.assertIn(r.status_code, (409, 422), version)
        self.assertEqual(self.releases.active_version(), "gap_42_v29")
        missing_confirm = self.call("post", "/api/admin/models/deploy", {"version": "gap_editor:r3", "reason": "test"})
        self.assertEqual(missing_confirm.status_code, 422)

    def test_deploy_then_rollback(self):
        r = self.call("post", "/api/admin/models/deploy", {"version": "gap_editor:r3", "reason": "평가 통과", "confirm": True})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["release"]["previous"], "gap_42_v29")
        self.assertEqual(self.releases.active_version(), "gap_editor:r3")
        self.assertEqual(orchestrator.active_models()["gap_id"], "gap_editor:r3")
        listing = self.call("get", "/api/admin/models/versions").json()
        self.assertEqual(listing["active"], "gap_editor:r3")
        self.assertEqual(listing["history"][-1]["actor"], "u2")
        r = self.call("post", "/api/admin/models/rollback", {"reason": "되돌리기", "confirm": True})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.releases.active_version(), "gap_42_v29")
        self.assertEqual(len(self.call("get", "/api/admin/models/versions").json()["history"]), 2)

    def test_rollback_without_history_is_conflict(self):
        r = self.call("post", "/api/admin/models/rollback", {"reason": "없음", "confirm": True})
        self.assertEqual(r.status_code, 409)


class FeedbackSchema(unittest.TestCase):
    def test_member_feedback_accepts_neural_source(self):
        from web_starter.members import FeedbackEvent
        self.assertEqual(FeedbackEvent(rule="neural_correction", source="neural", decision="accepted").source, "neural")
        with self.assertRaises(Exception):
            FeedbackEvent(rule="neural_correction", source="unknown", decision="accepted")
