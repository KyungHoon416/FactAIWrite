"""Publication gate for the activity statistics notice.

Exit 0 only when every operator field in web_starter/static/portal.js is filled.
Run before deploying the user site with the notice and before HWT_TRAFFIC=on:

    .venv/bin/python qa/check_traffic_notice.py
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    portal = (ROOT / "web_starter/static/portal.js").read_text(encoding="utf-8")
    m = re.search(r"const TRAFFIC_OPERATOR = \{name: '(.*?)', contact: '(.*?)', effectiveDate: '(.*?)'\};", portal)
    if not m:
        print("FAIL: TRAFFIC_OPERATOR not found")
        return 1
    missing = [label for label, value in zip(("운영 주체", "문의처", "시행일"), m.groups())
               if not value.strip() or value.strip().startswith("[")]
    if missing:
        print("FAIL: operator details missing:", ", ".join(missing))
        return 1
    print("OK: operator details present; ready for operator review")
    return 0


if __name__ == "__main__":
    sys.exit(main())
