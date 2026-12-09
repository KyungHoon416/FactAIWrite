"""Keep the public retention notice aligned with server-side expiry settings."""
from datetime import timedelta
from pathlib import Path
import unittest

from web_starter.traffic import AGGREGATE_TTL, ID_TTL

ROOT = Path(__file__).resolve().parents[1]


class TrafficNotice(unittest.TestCase):
    def test_retention_and_storage_scope(self):
        for path in ("web_starter/static/portal.js", "docs/TRAFFIC_PRIVACY_NOTICE.md"):
            text = (ROOT / path).read_text()
            for ttl in (ID_TTL, AGGREGATE_TTL):
                self.assertIn(f"{ttl // timedelta(days=1)}일 후 만료", text)
            for phrase in ("이용 통계 저장소", "자동 삭제 대상", "Do Not Track", "Global Privacy Control"):
                self.assertIn(phrase, text)
