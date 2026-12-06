"""Grant or remove the admin role (Firebase Auth custom claim) for an ID account.

Roles exist only as the `role` custom claim; the API never accepts a role from a
request. Uses the gcloud CLI's access token (Identity Toolkit REST), so no
service-account key is needed. The user must sign in again for the new claim.

    CLOUDSDK_PYTHON=python3.11 .venv/bin/python scripts/set_role.py --project factaiwrite --id <아이디> --role admin
    ... --role member   # remove admin
"""
import argparse
import json
import re
import subprocess
import sys
import urllib.request

ID_DOMAIN = "id.factaiwrite.web.app"
ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{3,19}$")


def call(project, token, method, body):
    req = urllib.request.Request(
        f"https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts:{method}",
        data=json.dumps(body).encode(), method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "x-goog-user-project": project})
    with urllib.request.urlopen(req) as resp:
        return json.load(resp)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--id", required=True, help="login ID (not email)")
    parser.add_argument("--role", choices=("admin", "member"), required=True)
    args = parser.parse_args()
    login_id = args.id.strip().lower()
    if not ID_PATTERN.match(login_id):
        sys.exit("invalid ID")
    token = subprocess.run(["gcloud", "auth", "print-access-token"], check=True,
                           capture_output=True, text=True).stdout.strip()
    found = call(args.project, token, "lookup", {"email": [f"{login_id}@{ID_DOMAIN}"]}).get("users", [])
    if len(found) != 1:
        sys.exit("account not found")
    user = found[0]
    claims = json.loads(user.get("customAttributes") or "{}")
    if args.role == "admin":
        claims["role"] = "admin"
    else:
        claims.pop("role", None)
    call(args.project, token, "update", {"localId": user["localId"], "customAttributes": json.dumps(claims)})
    print(f"{login_id}: role={args.role} (sign in again to apply)")


if __name__ == "__main__":
    main()
