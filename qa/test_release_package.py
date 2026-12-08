"""The runtime package must be isolated from private and research material."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.package_local_release import ROOT, build_bundle, neural_complete, source_files


class ReleasePackageTests(unittest.TestCase):
    def test_allowlist_and_isolated_real_engine(self):
        with tempfile.TemporaryDirectory(prefix="hwt-release-") as directory:
            out = Path(directory) / "runtime"
            result = build_bundle(out)
            files = [p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()]
            self.assertEqual(result["files"], len(files))
            for path in files:
                self.assertNotIn("private_reference", path)
                self.assertNotIn("/data/", path)
                self.assertNotIn("/tests/", path)
                self.assertNotIn("clre/api.py", path)
                self.assertFalse(Path(path).name.startswith("train_"))
                self.assertFalse(path.endswith((".jsonl", ".db", ".sqlite", ".sqlite3")))
            for line in (out / "MANIFEST.sha256").read_text().splitlines():
                expected, name = line.split("  ", 1)
                self.assertEqual(expected, hashlib.sha256((out / name).read_bytes()).hexdigest())
            release = json.loads((out / "RELEASE.json").read_text())
            self.assertFalse(release["public_deployment_approved"])
            self.assertEqual(release["service_version"], "0.2.0")
            self.assertTrue(release["generator_available"])
            self.assertEqual(release["generation_mode_default"], "off")
            self.assertFalse(release["generated_suggestions_default_selected"])
            # A new interpreter with the bundle as cwd cannot reuse source-tree
            # imports. This also validates the packaged models and their paths.
            smoke = r'''
from pathlib import Path
import json
import sys
from fastapi.testclient import TestClient
from web_starter.app import app
import clre.unified_editorial as engine
assert Path(engine.__file__).resolve().is_relative_to(Path.cwd())
with TestClient(app, base_url="http://127.0.0.1:8000") as client:
    req = {"text": "실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.", "genre": "resume"}
    review = client.post("/api/review", json=req)
    assert review.status_code == 200, review.text
    report = review.json()
    assert len(report["edits"]) == 2
    accepted = client.post("/api/accept", json={**req, "source_sha256": report["source_sha256"], "selected_ids": [report["edits"][0]["id"]]})
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["output"] == "실무 경험을 쌓았습니다. 자료를 검토하여 전달했습니다."
    # This synthetic example has no current rule proposal. It must be generated
    # by the real packaged model, then explicitly selected and revalidated.
    generated_req = {"text": "자료를 검토해서 전달했습니다.", "genre": "general", "allow_structure": False}
    off = client.post("/api/review", json={**generated_req, "generation_mode": "off"})
    assert off.status_code == 200, off.text
    assert off.json()["edits"] == []
    generated = client.post("/api/review", json={**generated_req, "generation_mode": "suggest"})
    assert generated.status_code == 200, generated.text
    proposal = generated.json()
    assert proposal["original"] == generated_req["text"] == proposal["output"]
    assert proposal["applied"] is False
    assert len(proposal["edits"]) == 1, proposal
    assert proposal["preview"] == generated_req["text"], proposal
    assert proposal["edits"][0]["replacement"] == "자료를 검토해 전달했습니다.", proposal
    assert proposal["edits"][0]["source"] == "generator"
    assert proposal["edits"][0]["default_selected"] is False
    assert proposal["edits"][0]["preview_start"] is None
    release = json.loads(Path("RELEASE.json").read_text())
    assert proposal["generation"]["model_sha256"] == release["generator_identity_sha256"]
    generated_accept = client.post("/api/accept", json={**generated_req,
        "generation_mode": "suggest", "source_sha256": proposal["source_sha256"],
        "selected_ids": [proposal["edits"][0]["id"]]})
    assert generated_accept.status_code == 200, generated_accept.text
    assert generated_accept.json()["applied"] is True
    assert generated_accept.json()["output"] == "자료를 검토해 전달했습니다."
    assert client.get("/").status_code == 200
    for asset in ("/portal.js", "/portal.css"):
        static = client.get(asset)
        assert static.status_code == 200, asset
        assert len(static.content) > 100, asset
    for path in ("/api/v1/feedback", "/api/v1/editorial/review", "/private_reference/hwt_self_intro_input.txt"):
        assert client.get(path).status_code in (404, 405)
    # Neural correction stage: off by default, runnable from packaged files only.
    if Path("hwt_engine_v50/models/edit_router_v32/weights.pt").is_file():
        import hwt_orchestrator.orchestrator as orch
        assert Path(orch.__file__).resolve().is_relative_to(Path.cwd())
        assert client.get("/api/health").json()["neural_mode"] == "off"
        catalog = client.get("/api/models")
        assert catalog.status_code == 200, catalog.text
        neural_req = {"text": "보고서을 작성할때 자료 를 꼼꼼히 확인했습니다.", "genre": "resume"}
        default = client.post("/api/review", json=neural_req).json()
        assert default["neural_mode"] == "off" and not [e for e in default["edits"] if e["source"] == "neural"]
        on = client.post("/api/review", json={**neural_req, "neural_mode": "standard"})
        assert on.status_code == 200, on.text
        invoked = {m["model_id"] for m in on.json()["neural_execution"]["models_invoked"]}
        assert {"edit_router_v32", "semantic_pair_v24"} & invoked or "gap_42_v29" in invoked, invoked
        assert "neural_stage_unavailable" not in " ".join(on.json().get("warnings", []))
        status = client.get("/api/models/status").json()
        assert status["models_loaded"] is True and status["stats"]["reviews"]["standard"] >= 1
assert not list(Path.cwd().rglob("*.jsonl"))
assert not list(Path.cwd().rglob("*.db"))
assert not any(name.startswith("clre.train_") for name in sys.modules)
print("isolated bundle real rule and generation review/accept/static/private-path smoke passed")
'''
            process = subprocess.run([sys.executable, "-c", smoke], cwd=out,
                                     capture_output=True, text=True, timeout=90)
            self.assertEqual(process.returncode, 0, process.stdout + process.stderr)

    def test_existing_output_is_never_overwritten(self):
        with tempfile.TemporaryDirectory(prefix="hwt-release-") as directory:
            path = Path(directory)
            marker = path / "keep.txt"
            marker.write_text("keep")
            with self.assertRaises(ValueError):
                build_bundle(path)
            self.assertEqual(marker.read_text(), "keep")

    def test_source_allowlist_excludes_research_api(self):
        files = source_files(ROOT)
        self.assertNotIn("hwt_engine_v50/clre/api.py", files)
        self.assertFalse(any(Path(name).name.startswith("train_") for name in files))
        # editorial_rank, style_generator; with the full local handoff also the neural
        # stage: router, gap, attention, semantic (engine) + retrained gap_editor r3, r5.
        neural = neural_complete(ROOT)
        self.assertEqual(sum(name.endswith("weights.pt") for name in files), 8 if neural else 2)
        self.assertEqual(sum("/models/" in name for name in files), 10 if neural else 3)
        self.assertFalse(any("/datasets/" in name or "/training/" in name for name in files))
        self.assertIn("hwt_engine_v50/models/style_generator_v50/metadata.json", files)


if __name__ == "__main__":
    unittest.main()


class HostedModulesPackaged(unittest.TestCase):
    def test_every_service_module_is_in_the_bundle(self):
        # A module missing from the allowlist only fails at Cloud Run startup.
        packaged = set(source_files())
        for module in (ROOT / "web_starter").glob("*.py"):
            self.assertIn(f"web_starter/{module.name}", packaged, module.name)
