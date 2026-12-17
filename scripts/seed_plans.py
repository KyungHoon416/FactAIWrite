"""Write the plan catalogue to Firestore `plans/{code}` via the REST API.

By default this writes EXAMPLE monthly plans, for development only. With
--review-pack-only, create only plans/review20, never overwrite a price.
Uses the gcloud CLI's access token, so no service-account key file is needed.

    CLOUDSDK_PYTHON=python3.11 .venv/bin/python scripts/seed_plans.py --project factaiwrite
"""
import argparse
import json
from pathlib import Path
import subprocess
import urllib.request

PLANS = {
    "free": {"name": "Free", "description": "가볍게 시작하는 문장 정리", "monthly": 0, "yearly": 0,
             "limits": {"monthlyReviews": 20, "monthlyChars": 100000, "maxCharsPerReview": 20000,
                        "maxDocuments": 20, "generation": True},
             "features": ["월 20회 분석 (예시 한도)", "문서 이력 최대 20개", "신경망 문장 제안"], "sortOrder": 0},
    "plus": {"name": "Plus", "description": "매일 쓰는 문서에 조금 더 여유를", "monthly": 9900, "yearly": 94800,
             "limits": {"monthlyReviews": 300, "monthlyChars": 1500000, "maxCharsPerReview": 20000,
                        "maxDocuments": 200, "generation": True},
             "features": ["월 300회 분석 (예시 한도)", "문서 이력 최대 200개", "신경망 문장 제안"], "sortOrder": 1},
    "team": {"name": "Team", "description": "함께 쓰는 작업 공간의 다음 모습", "monthly": 29900, "yearly": 286800,
             "limits": {"monthlyReviews": 1200, "monthlyChars": 6000000, "maxCharsPerReview": 20000,
                        "maxDocuments": 1000, "generation": True},
             "features": ["월 1,200회 분석 (예시 한도)", "문서 이력 최대 1,000개", "팀 기능은 미연결"], "sortOrder": 2},
}


def value(v):
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, str):
        return {"stringValue": v}
    if isinstance(v, list):
        return {"arrayValue": {"values": [value(x) for x in v]}}
    if isinstance(v, dict):
        return {"mapValue": {"fields": {k: value(x) for k, x in v.items()}}}
    raise TypeError(type(v))


def review_pack():
    return json.loads(Path(__file__).with_name("review20.json").read_text(encoding="utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--review-pack-only", action="store_true",
                        help="Create just the 20-review pack without replacing any existing document")
    args = parser.parse_args()
    token = subprocess.run(["gcloud", "auth", "print-access-token"], check=True,
                           capture_output=True, text=True).stdout.strip()
    base = f"https://firestore.googleapis.com/v1/projects/{args.project}/databases/(default)/documents/plans"
    catalogue = {"review20": review_pack()} if args.review_pack_only else PLANS
    for code, plan in catalogue.items():
        doc = plan if args.review_pack_only else {
            "name": plan["name"], "description": plan["description"], "currency": "KRW",
            "prices": {"monthly": plan["monthly"], "yearly": plan["yearly"]},
            "limits": plan["limits"], "features": plan["features"], "active": True,
            "example": True, "sortOrder": plan["sortOrder"], "version": 1,
        }
        body = json.dumps({"fields": {k: value(v) for k, v in doc.items()}}).encode()
        url = f"{base}/{code}" + ("?currentDocument.exists=false" if args.review_pack_only else "")
        req = urllib.request.Request(url, data=body, method="PATCH", headers={
            "Authorization": f"Bearer {token}", "Content-Type": "application/json",
            "x-goog-user-project": args.project})
        with urllib.request.urlopen(req) as resp:
            print(code, resp.status)


if __name__ == "__main__":
    main()
