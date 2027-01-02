"""Build a local-only runtime bundle from an explicit, reviewed file allowlist.

This script never deploys or starts a server. Frozen engine files must match the
handoff manifest. Do not expand the allowlist with recursive directory copies.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
SERVICE_VERSION = "0.2.0"
ENGINE_MODULES = (
    "__init__", "discourse", "document_context", "document_editor", "dynamic",
    "editorial_rank", "engine", "feedback", "generative", "korean_nlp",
    "neural", "preference", "quality", "reconstruction", "semantic",
    "structural_semantic", "style_core", "syntax", "unified", "unified_editorial",
    # PointerEditor import closure; no training modules or training data.
    "pointer_editor", "neural_editor", "morph_editor", "neural_grammar", "extended_editor",
)
REQUIRED_FILES = (
    "web_starter/app.py",
    *(f"web_starter/payment/{name}.php" for name in (
        "common", "firestore", "gateway", "orders", "settlement", "subscriptions", "worker")),
    "web_starter/generation.py",
    "web_starter/static/index.html",
    *(f"web_starter/static/home/{name}" for name in (
        "home.css", "home.js", "desk.css", "desk.js", "account.css", "check.webp", "mascots.webp", "mascots-mobile.webp",
        "FactType.woff2", "Pretendard-LICENSE.txt", "gsap.min.js", "ScrollTrigger.min.js")),
    "web_starter/static/seo.js",
    "web_starter/static/favicon.svg",
    "web_starter/static/share-card.png",
    "web_starter/static/import.js",
    "web_starter/static/traffic.js",
    "web_starter/static/pdf/LICENSE",
    "web_starter/static/pdf/pdf.min.mjs",
    "web_starter/static/pdf/pdf.worker.min.mjs",
    "web_starter/static/editor-api.js",
    "web_starter/static/app.js",
    "web_starter/static/style.css",
    "web_starter/static/portal.js",
    "web_starter/static/portal.css",
    "web_starter/static/notices/signup.html",
    "web_starter/static/notices/marketing.html",
    "web_starter/static/notices/advertising.html",
    *(f"web_starter/static/social/{name}" for name in (
        "google-button.svg", "kakao-button.svg", "apple-button.png", "naver-button.png")),
    "web_starter/static/terms.html",
    "web_starter/static/terms.css",
    "web_starter/static/privacy-policy.html",
    "web_starter/static/policy.css",
    "web_starter/static/operator-info.js",
    "web_starter/requirements-lock.txt",
    *(f"hwt_engine_v50/clre/{name}.py" for name in ENGINE_MODULES),
    "hwt_engine_v50/clre/graph.json",
    "hwt_engine_v50/clre/vocabulary.json",
    "hwt_engine_v50/models/editorial_rank_v50/weights.pt",
    "hwt_engine_v50/models/style_generator_v50/metadata.json",
    "hwt_engine_v50/models/style_generator_v50/weights.pt",
)
# Only these service modules may be added without revisiting the package policy.
OPTIONAL_FILES = (
    "web_starter/__init__.py", "web_starter/security.py", "web_starter/config.py",
    # Firebase accounts (session/profile/plans only; mounted with HWT_ACCOUNTS=firebase).
    "web_starter/accounts.py", "web_starter/admin_plans.py", "web_starter/faqs.py", "web_starter/members.py", "web_starter/static/auth.js",
    "web_starter/email_reset.py", "web_starter/rejoin.py", "web_starter/plan_dates.py", "web_starter/report_dates.py",
    "web_starter/published_policies.py", "web_starter/member_prices.py",
    "web_starter/model_admin.py", "web_starter/traffic.py", "web_starter/social.py", "web_starter/payments.py",
    # Neural correction stage (off unless HWT_NEURAL_MODE=standard). Runtime code
    # only: no training scripts, datasets or evaluation tools.
    "hwt_orchestrator/__init__.py", "hwt_orchestrator/orchestrator.py",
    "hwt_orchestrator/validators.py", "hwt_orchestrator/releases.py", "hwt_orchestrator/document_review.py",
    "model_store/registry.json",
)
# The neural stage's engine modules/checkpoints and the retrained gap editor are
# not in the public repository. They are bundled only when the full local handoff
# is present; engine files are still verified against the frozen manifest. Without
# them the bundle runs with neural_mode reporting a stage warning (rules unchanged).
NEURAL_FILES = (
    *(f"hwt_engine_v50/clre/{name}.py" for name in ("edit_router", "gap_editor", "attention_editor",
                                                    "semantic_learning")),
    "hwt_engine_v50/models/edit_router_v32/metadata.json",
    "hwt_engine_v50/models/edit_router_v32/weights.pt",
    "hwt_engine_v50/models/gap_42_v29/metadata.json",
    "hwt_engine_v50/models/gap_42_v29/weights.pt",
    "hwt_engine_v50/models/attention_editor_v23/metadata.json",
    "hwt_engine_v50/models/attention_editor_v23/weights.pt",
    "hwt_engine_v50/models/semantic_pair_v24/weights.pt",
    # Retrained versions that passed the service gate (deployable via admin API).
    # r5 is the current candidate; r3 stays as the rollback target.
    "model_store/gap_editor/r3/metadata.json", "model_store/gap_editor/r3/weights.pt",
    "model_store/gap_editor/r5/metadata.json", "model_store/gap_editor/r5/weights.pt",
)


def neural_complete(root: Path = ROOT) -> bool:
    return all((root / name).is_file() for name in NEURAL_FILES)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_files(root: Path = ROOT) -> list[str]:
    files = list(REQUIRED_FILES)
    files.extend(name for name in OPTIONAL_FILES if (root / name).is_file())
    if neural_complete(root):  # all or nothing: a partial model set is never packaged
        files.extend(NEURAL_FILES)
    for name in files:
        path = root / name
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Missing file or symlink is not allowed: {name}")
        # Reject symlinked parent directories, including a path pointing outside
        # the source tree; packaging must not pull external files implicitly.
        if path.resolve() != root.resolve() / name:
            raise ValueError(f"Noncanonical source path: {name}")
    return sorted(files)


def verify_engine(root: Path, files: list[str]) -> None:
    frozen = {}
    # Public checkouts contain only reviewed runtime hashes; the full handoff
    # manifest also lists private/research material and stays local.
    manifest = root / "RUNTIME_MANIFEST.sha256"
    if not manifest.is_file():
        manifest = root / "MANIFEST.sha256"
    for line in manifest.read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        frozen[name] = digest
    for name in files:
        if name.startswith("hwt_engine_v50/"):
            if name not in frozen or sha256(root / name) != frozen[name]:
                raise ValueError(f"Frozen engine integrity check failed: {name}")


RUN_GUIDE = """# HWT local runtime 0.2.0

This bundle is for a local, non-member preview only. Public hosting, accounts,
payment and feedback collection are not enabled or approved.

Python 3.11 was used for validation. From this directory:

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r web_starter/requirements-lock.txt
.venv/bin/python -m uvicorn web_starter.app:app --host 127.0.0.1 --port 8000 --no-access-log
```

Open http://127.0.0.1:8000. Keep the loopback address and access logging disabled.
Navigation includes account, pricing/billing, usage, history and admin previews.
Account and payment forms are frontend demonstrations, with no authentication,
charges or real admin privileges. Explicitly saved documents and successful
review counters live only in current-tab memory and reset on reload/logout.
Do not mount clre.api or expose the repository root as static files. The existing
feedback module is an import dependency of the frozen engine; no feedback API
is mounted and no feedback dataset is included.

Review suggestions before accepting them. Surface checks do not prove general
semantic equivalence. No source document is saved or used for training by this
service. Closing/reloading the page clears the document in the editor.

The existing local style_generator_v50 model can produce experimental proposals
with generation_mode="suggest". The API defaults to generation_mode="off".
Generated proposals begin unselected in the editor and require a deliberate
selection before server revalidation and application. This is not unrestricted
rewriting or a claim that generated text preserves every fact or meaning.
No training, external model download, or public deployment is performed.
To disable generation, uncheck the experimental option or send generation_mode
"off". Existing 0.1.0 artifacts are preserved for a complete rollback.

RELEASE.json contains source and model hashes; MANIFEST.sha256 lists all other
bundle files for verification. The lock records the tested environment rather
than a completed vulnerability, licensing, or cross-platform audit.
"""


def build_bundle(output: Path, root: Path = ROOT) -> dict:
    root = root.resolve()
    output = output.resolve()
    if output.exists():
        raise ValueError("Output already exists; choose a new directory.")
    # Prevent release generation anywhere inside the frozen engine/private data.
    for protected in (root / "hwt_engine_v50", root / "private_reference"):
        if output == protected or protected in output.parents:
            raise ValueError("Output cannot be inside protected source directories.")
    files = source_files(root)
    verify_engine(root, files)
    # Read source bytes once before creating any output. Hash exactly what is
    # packaged, so a concurrently edited service file cannot mismatch its hash.
    payload = {name: (root / name).read_bytes() for name in files}
    generator_identity = hashlib.sha256()
    for filename in ("weights.pt", "metadata.json"):
        data = payload[f"hwt_engine_v50/models/style_generator_v50/{filename}"]
        generator_identity.update(filename.encode() + b"\0" + data)
    metadata = {
        "service_version": SERVICE_VERSION,
        "engine_version": "5.0.0",
        "mode": "local_only",
        "public_deployment_approved": False,
        "router_enabled": False,
        "legacy_engine_generator_enabled": False,
        "generator_available": True,
        "generator_model_version": "style_generator_v50",
        "generator_identity_sha256": generator_identity.hexdigest(),
        "generation_mode_default": "off",
        "generation_modes": ["off", "suggest"],
        "generated_suggestions_default_selected": False,
        "generated_suggestions_require_selection": True,
        "source_files": {
            name: hashlib.sha256(data).hexdigest() for name, data in payload.items()
        },
        "omitted": ["private_reference", "data", "tests", "reports", "clre/api.py",
                    "training scripts", "other model weights", "feedback databases"],
    }
    output.mkdir(parents=True)
    for name, data in payload.items():
        target = output / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (output / "README.md").write_text(RUN_GUIDE, encoding="utf-8")
    (output / "RELEASE.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    included = [*files, "README.md", "RELEASE.json"]
    (output / "MANIFEST.sha256").write_text(
        "".join(f"{sha256(output / name)}  {name}\n" for name in sorted(included)),
        encoding="utf-8",
    )
    return {"output": str(output), "files": len(included) + 1,
            "model_sha256": metadata["source_files"][
                "hwt_engine_v50/models/editorial_rank_v50/weights.pt"],
            "generator_model_sha256": metadata["source_files"][
                "hwt_engine_v50/models/style_generator_v50/weights.pt"],
            "generator_metadata_sha256": metadata["source_files"][
                "hwt_engine_v50/models/style_generator_v50/metadata.json"]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True,
                        help="New directory for the local runtime bundle")
    args = parser.parse_args()
    try:
        result = build_bundle(args.output)
    except (OSError, ValueError) as exc:
        print(f"Cannot build release: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
