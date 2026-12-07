"""Generation-check refinements and the v51 runtime. Synthetic sentences only."""
import importlib
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "hwt_engine_v50"))
importlib.import_module("web_starter.app")  # engine path setup
from web_starter import generation as g

SRC = "프로젝트 초기에 기존 데이터 구조를 분석하여 문제의 원인을 정리하였고, 개선 방안을 팀과 공유하였습니다."


def passes(candidate, structure=False, source=SRC):
    return g.candidate_checks(source, candidate, [], structure)[1] is None


class ContractedTense(unittest.TestCase):
    def test_hayeot_to_haet_is_same_tense(self):
        self.assertTrue(passes(SRC.replace("정리하였고", "정리했고")))
        self.assertTrue(passes(SRC.replace("공유하였습니다", "공유했습니다")))
        self.assertTrue(passes("프로젝트 초기에 기존 데이터 구조를 분석해 문제의 원인을 정리했고, 개선 방안을 팀과 공유했습니다."))

    def test_real_tense_and_polarity_changes_still_fail(self):
        self.assertEqual(g.candidate_checks(SRC, SRC.replace("공유하였습니다", "공유하겠습니다"), [], False)[1],
                         "tense_or_polarity")
        self.assertFalse(passes(SRC.replace("분석하여", "분석하지 않고")))
        self.assertFalse(passes(SRC.replace("분석하여", "분석하며")))  # different connective class


class RiskView(unittest.TestCase):
    def test_idioms_are_not_negation(self):
        from clre.reconstruction import RISK
        for text in ("끊임없는 성장을 추구합니다.", "문제 해결뿐만 아니라 협업도 했습니다.", "틀림없이 완료했습니다."):
            self.assertIsNone(RISK.search(g.risk_view(text)), text)
        for text in ("그치지 않고 개선했습니다.", "시간이 없었습니다.", "제가 아니라 팀이 했습니다.", "확인하지 못했습니다."):
            self.assertIsNotNone(RISK.search(g.risk_view(text)), text)


class GeneratorSwitch(unittest.TestCase):
    def test_default_is_v50_and_invalid_value_refuses_to_start(self):
        self.assertEqual(g.GENERATOR, "v50")
        r = subprocess.run([sys.executable, "-c", "import web_starter.generation"], cwd=ROOT,
                           env={"HWT_GENERATOR": "v9", "PATH": ""}, capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)


@unittest.skipUnless((ROOT / "models/style_generator_v51/weights.pt").is_file(), "v51 weights not built")
class V51Runtime(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from web_starter.generator_v51 import CharEditor
        cls.editor = CharEditor.load()

    def test_terminates_within_length_bound(self):
        text = "또한 팀과 함께 배포 절차를 정리하여 공유하였습니다."
        out = self.editor.generate(text)
        self.assertTrue(out["terminated"])
        self.assertLessEqual(len(out["candidate"]), int(len(text) * 1.4) + 8)

    def test_never_loops(self):
        text = "또한 여러 부서와 함께 흩어져 있던 운영 지표를 정리하여 주간 회의에서 공유하고, 핵심 기능의 개선 방안을 문서화했습니다."
        out = self.editor.generate(text)["candidate"]
        grams = [out[i:i + 6] for i in range(len(out) - 5)]
        repeated = {x for x in grams if grams.count(x) > 1 and x not in text}
        self.assertEqual(repeated, set())


if __name__ == "__main__":
    unittest.main()
