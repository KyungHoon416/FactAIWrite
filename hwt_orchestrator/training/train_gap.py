"""Retrain the HWT gap editor (spacing / spelling / particle) as a NEW version.

* Warm start from the frozen engine checkpoint ``gap_42_v29`` (read-only).
* Vocabulary, action and insertion lists are only *extended*; existing indices
  keep their trained rows, so the network is the same ``GapNetwork`` class and
  loads with the engine's own ``GapEditor.load(folder)``.
* Output goes to ``model_store/gap_editor/<version>/``; nothing is written to
  ``hwt_engine_v50``.

    .venv/bin/python -m hwt_orchestrator.training.train_gap --data model_store/datasets/inject_r1 --version r1
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "hwt_engine_v50"
sys.path.insert(0, str(ENGINE))

import torch  # noqa: E402
from clre.neural_editor import KEEP  # noqa: E402
from clre.gap_editor import GapNetwork, align_gaps, compose, batch  # noqa: E402

BASE = ENGINE / "models" / "gap_42_v29"
LEGACY_TRAIN = ("neural_train_v20.jsonl", "neural_protection_train_v23.jsonl", "extended_train_v28.jsonl")


def read(path: Path) -> list[dict]:
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def extend(old: list, new: set) -> list:
    return list(old) + sorted(v for v in new if v not in old)


def warm_start(base_meta: dict, vocab: dict, actions: list, gaps: list) -> GapNetwork:
    old = torch.load(BASE / "weights.pt", map_location="cpu", weights_only=True)
    model = GapNetwork(len(vocab) + 2, len(actions), len(gaps))
    state = model.state_dict()
    n_vocab, n_act, n_gap = len(base_meta["vocab"]) + 2, len(base_meta["actions"]), len(base_meta["insertions"])
    for key, value in old.items():
        target = state[key]
        if target.shape == value.shape:
            state[key] = value.clone()
        elif key == "embedding.weight":
            target[:n_vocab] = value; state[key] = target
        elif key == "decoder.2.weight" or key == "decoder.2.bias":
            target[:n_act] = value; state[key] = target
        elif key.startswith("gap_decoder.2."):
            target[:n_gap] = value; state[key] = target
        else:
            raise ValueError(f"unexpected shape change in {key}")
    model.load_state_dict(state)
    return model


def train(data_dir: Path, version: str, epochs: int, lr: float, seed: int) -> dict:
    torch.set_num_threads(4)
    torch.manual_seed(seed); rng = random.Random(seed)
    base_meta = json.loads((BASE / "metadata.json").read_text(encoding="utf-8"))
    train_rows, val_rows = read(data_dir / "train.jsonl"), read(data_dir / "validation.jsonl")
    held_out = {r["reference"] for r in read(data_dir / "validation.jsonl") + read(data_dir / "test.jsonl")}
    legacy = [r for f in LEGACY_TRAIN for r in read(ENGINE / "data" / f) if r["reference"] not in held_out]
    rows = [{"source": r["source"], "reference": r["reference"]} for r in train_rows] + legacy
    rows = [r for r in rows if len(r["source"]) <= 180]

    vocab = dict(base_meta["vocab"])
    for ch in sorted(set("".join(r["source"] for r in rows + val_rows)) - set(vocab)):
        vocab[ch] = len(vocab) + 2
    aligned = [align_gaps(r["source"], r["reference"]) for r in rows]
    assert all(compose(r["source"], a, g) == r["reference"] for r, (a, g) in zip(rows, aligned))
    val_aligned = [align_gaps(r["source"], r["reference"]) for r in val_rows]
    actions = extend(base_meta["actions"], {v for a, _ in aligned + val_aligned for v in a})
    gaps = extend(base_meta["insertions"], {v for _, g in aligned + val_aligned for v in g if v})
    labels = {v: i for i, v in enumerate(actions)}; inserts = {v: i for i, v in enumerate(gaps)}

    model = warm_start(base_meta, vocab, actions, gaps)
    opt = torch.optim.AdamW(model.parameters(), lr=lr)
    ce = torch.nn.CrossEntropyLoss(ignore_index=-100)
    gap_ce = torch.nn.CrossEntropyLoss(weight=torch.tensor([1.] + [12.] * (len(gaps) - 1)), ignore_index=-100)

    def loss(b):
        x, n, y, z = b; a, g = model(x, n)
        return ce(a.flatten(0, 1), y.flatten()) + gap_ce(g.flatten(0, 1), z.flatten())

    val_batches = [batch(val_rows[i:i + 64], vocab, labels, inserts) for i in range(0, len(val_rows), 64)]

    def val_loss():
        model.eval()
        with torch.no_grad():
            return sum(float(loss(b)) for b in val_batches) / len(val_batches)

    history, best, best_state, patience = [], float("inf"), None, 0
    initial = val_loss()
    for ep in range(epochs):
        t = time.perf_counter(); model.train(); shuffled = rows[:]; rng.shuffle(shuffled); total = 0.
        for i in range(0, len(shuffled), 64):
            opt.zero_grad(); l = loss(batch(shuffled[i:i + 64], vocab, labels, inserts)); l.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.); opt.step(); total += float(l)
        v = val_loss()
        history.append({"epoch": ep + 1, "train_loss": total / max(1, len(shuffled) // 64), "valid_loss": v,
                        "seconds": round(time.perf_counter() - t, 1)})
        print(json.dumps(history[-1]), flush=True)
        if v < best - 1e-4:
            best, best_state, patience = v, {k: x.clone() for k, x in model.state_dict().items()}, 0
        else:
            patience += 1
            if patience >= 2:
                break
    model.load_state_dict(best_state)

    out = ROOT / "model_store" / "gap_editor" / version
    out.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), out / "weights.pt")
    meta = dict(vocab=vocab, actions=actions, insertions=gaps, seed=seed, epochs=len(history))
    (out / "metadata.json").write_text(json.dumps(meta, ensure_ascii=False) + "\n", encoding="utf-8")
    report = {
        "model_id": "gap_editor", "version": version, "class": "clre.gap_editor.GapNetwork",
        "warm_start": str(BASE.relative_to(ROOT)),
        "warm_start_sha256": hashlib.sha256((BASE / "weights.pt").read_bytes()).hexdigest(),
        "parameters": sum(p.numel() for p in model.parameters()),
        "base_parameters": sum(v.numel() for v in torch.load(BASE / "weights.pt", map_location="cpu", weights_only=True).values()),
        "vocab": {"base": len(base_meta["vocab"]), "new": len(vocab)},
        "actions": {"base": base_meta["actions"], "added": actions[len(base_meta["actions"]):]},
        "insertions": {"base": base_meta["insertions"], "added": gaps[len(base_meta["insertions"]):]},
        "dataset": str(data_dir.relative_to(ROOT)), "train_rows": len(rows), "legacy_rows": len(legacy),
        "validation_rows": len(val_rows),
        "optimizer": "AdamW", "lr": lr, "batch_size": 64, "max_epochs": epochs, "early_stopping": "patience 2 on validation loss",
        "initial_valid_loss": initial, "best_valid_loss": best, "history": history,
        "weights_sha256": hashlib.sha256((out / "weights.pt").read_bytes()).hexdigest(),
    }
    (out / "train_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--lr", type=float, default=0.002)
    ap.add_argument("--seed", type=int, default=42)
    a = ap.parse_args()
    r = train(a.data.resolve(), a.version, a.epochs, a.lr, a.seed)
    print({k: r[k] for k in ("parameters", "base_parameters", "vocab", "actions", "insertions", "train_rows", "best_valid_loss")})


if __name__ == "__main__":
    main()
