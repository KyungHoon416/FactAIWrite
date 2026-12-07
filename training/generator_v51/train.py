"""Train the v51 character pointer-generator on training/generator_v51/data/pairs.jsonl.

    .venv/bin/python training/generator_v51/train.py --epochs 8

Writes models/style_generator_v51/{weights.pt, metadata.json, TRAIN_LOG.json}.
Seeded; the data file hash is recorded so a model can be traced to its corpus.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import random
import sys
import time

import torch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from web_starter.generator_v51 import BOS, EOS, MODEL_DIR, SPECIAL, UNK, CharEditor, CharPointer, encode_source  # noqa: E402

DATA = ROOT / "training/generator_v51/data/pairs.jsonl"


def batch(rows, vocab, device):
    encoded = [encode_source(r["source"], vocab) for r in rows]
    lengths = torch.tensor([len(e[0]) for e in encoded])
    S = int(lengths.max())
    T = max(len(r["reference"]) for r in rows) + 1
    B = len(rows)
    x = torch.zeros(B, S, dtype=torch.long)
    ids = torch.zeros(B, S, dtype=torch.long)
    prev = torch.zeros(B, T, dtype=torch.long)
    y = torch.full((B, T), -100, dtype=torch.long)
    extra = 0
    for i, ((chars, xi, si, oov), r) in enumerate(zip(encoded, rows)):
        x[i, :len(xi)] = torch.tensor(xi)
        ids[i, :len(si)] = torch.tensor(si)
        extra = max(extra, len(oov))
        target = []
        for c in r["reference"]:
            if c in vocab:
                target.append(vocab[c])
            elif c in oov:
                target.append(len(vocab) + oov.index(c))
            else:
                raise ValueError("target character is neither in vocab nor copyable")
        target.append(EOS)
        y[i, :len(target)] = torch.tensor(target)
        prev[i, :len(target)] = torch.tensor([BOS] + [t if t < len(vocab) else UNK for t in target[:-1]])
    return x.to(device), ids.to(device), lengths, prev.to(device), y.to(device), extra


def nll(dist, y):
    picked = dist.gather(-1, y.clamp_min(0).unsqueeze(-1)).squeeze(-1)
    return -picked[y != -100].clamp_min(1e-9).log().mean()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--device", default="mps" if torch.backends.mps.is_available() else "cpu")
    parser.add_argument("--out", type=Path, default=MODEL_DIR)
    args = parser.parse_args()
    torch.manual_seed(51)
    rng = random.Random(51)
    raw = DATA.read_bytes()
    rows = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
    train = [r for r in rows if r["split"] == "train"]
    valid = [r for r in rows if r["split"] == "valid"]
    # Vocabulary from training text only; unseen characters are handled by copying.
    chars = sorted({c for r in train for k in ("source", "reference") for c in r[k]})
    vocab = {t: i for i, t in enumerate(SPECIAL)}
    for c in chars:
        vocab[c] = len(vocab)
    meta = {"version": "style_generator_v51", "embedding": 128, "hidden": 192, "vocab": vocab,
            "data_sha256": hashlib.sha256(raw).hexdigest(), "train_n": len(train), "valid_n": len(valid),
            "seed": 51, "epochs": args.epochs, "objective": "house-style non-structure edits + copy"}
    device = torch.device(args.device)
    net = CharPointer(len(vocab), meta["embedding"], meta["hidden"]).to(device)
    meta["parameters"] = sum(p.numel() for p in net.parameters())
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=args.epochs * ((len(train) + args.batch - 1) // args.batch))
    history = []
    for epoch in range(args.epochs):
        started = time.time()
        rng.shuffle(train)
        # Length-bucketed batches keep padding small.
        order = sorted(range(len(train)), key=lambda i: len(train[i]["source"]) + rng.random() * 8)
        batches = [order[i:i + args.batch] for i in range(0, len(order), args.batch)]
        rng.shuffle(batches)
        net.train()
        total = steps = 0
        for idx in batches:
            x, ids, lengths, prev, y, extra = batch([train[i] for i in idx], vocab, device)
            x = x.masked_fill((torch.rand(x.shape, device=device) < .03) & (x > EOS), UNK)  # robustness to unseen chars
            opt.zero_grad()
            loss = nll(net(x, ids, lengths, prev, extra), y)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            opt.step()
            sched.step()
            total += float(loss.detach())
            steps += 1
        net.eval()
        with torch.no_grad():
            vloss = [float(nll(net(*batch(valid[i:i + 128], vocab, device)[:4], batch(valid[i:i + 128], vocab, device)[5]),
                               batch(valid[i:i + 128], vocab, device)[4])) for i in range(0, len(valid), 128)]
        history.append({"epoch": epoch + 1, "train_loss": total / steps, "valid_loss": sum(vloss) / len(vloss),
                        "seconds": round(time.time() - started, 1)})
        print(json.dumps(history[-1]), flush=True)
    args.out.mkdir(parents=True, exist_ok=True)
    net = net.to("cpu")
    torch.save(net.state_dict(), args.out / "weights.pt")
    (args.out / "metadata.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (args.out / "TRAIN_LOG.json").write_text(json.dumps({**{k: v for k, v in meta.items() if k != "vocab"},
                                                         "vocab_size": len(vocab), "history": history,
                                                         "device": args.device}, ensure_ascii=False, indent=1),
                                             encoding="utf-8")
    # Sanity: the saved model loads through the runtime class.
    editor = CharEditor.load(args.out)
    print(editor.generate(valid[0]["source"]), "|", valid[0]["reference"])


if __name__ == "__main__":
    main()
