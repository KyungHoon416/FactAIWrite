"""v51 style generator: character-level pointer-generator (runtime only).

Characters instead of a 186-word vocabulary, so any Korean/English/number text
can be copied. A copy gate mixes generating a character with copying one from
the source. Decoding is greedy with hard limits: output length <= 1.4x source
+ 8, and a character that would repeat a 6-gram absent from the source is
never chosen. Training code lives in training/generator_v51 (not deployed).
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path

import torch
from torch import nn

PAD, UNK, BOS, EOS = 0, 1, 2, 3
SPECIAL = ["<PAD>", "<UNK>", "<BOS>", "<EOS>"]
MODEL_DIR = Path(__file__).resolve().parents[1] / "models" / "style_generator_v51"
NGRAM = 6


class CharPointer(nn.Module):
    def __init__(self, vocab_size, embedding=128, hidden=192):
        super().__init__()
        self.vocab_size = vocab_size
        self.embedding = nn.Embedding(vocab_size, embedding, padding_idx=PAD)
        self.encoder = nn.GRU(embedding, hidden, bidirectional=True, batch_first=True)
        self.bridge = nn.Linear(hidden * 2, hidden * 2)
        self.decoder = nn.GRU(embedding, hidden * 2, batch_first=True)
        self.query = nn.Linear(hidden * 2, hidden * 2, bias=False)
        self.out = nn.Linear(hidden * 4, vocab_size)
        self.gate = nn.Linear(hidden * 4 + embedding, 1)

    def encode(self, x, lengths):
        packed = nn.utils.rnn.pack_padded_sequence(self.embedding(x), lengths.cpu(), batch_first=True,
                                                   enforce_sorted=False)
        out, h = self.encoder(packed)
        enc, _ = nn.utils.rnn.pad_packed_sequence(out, batch_first=True, total_length=x.shape[1])
        state = torch.tanh(self.bridge(torch.cat([h[0], h[1]], -1))).unsqueeze(0)
        mask = torch.arange(x.shape[1], device=x.device)[None, :] < lengths.to(x.device)[:, None]
        return enc, state, mask

    def step(self, prev, state, enc, mask, src_ids, extra):
        """Decoder step(s); training passes the whole shifted target at once."""
        e = self.embedding(prev)
        dec, state = self.decoder(e, state)
        scores = self.query(dec) @ enc.transpose(1, 2) / enc.shape[-1] ** .5
        attn = scores.masked_fill(~mask[:, None, :], float("-inf")).softmax(-1)
        ctx = attn @ enc
        z = torch.cat([dec, ctx], -1)
        logits = self.out(z)
        logits[..., :EOS] = float("-inf")
        gate = torch.sigmoid(self.gate(torch.cat([z, e], -1)))
        dist = nn.functional.pad(gate * logits.softmax(-1), (0, extra))
        dist = dist.scatter_add(2, src_ids[:, None, :].expand(-1, prev.shape[1], -1), (1 - gate) * attn)
        return dist, state

    def forward(self, x, ids, lengths, prev, extra):
        enc, state, mask = self.encode(x, lengths)
        return self.step(prev, state, enc, mask, ids, extra)[0]


def encode_source(text, vocab):
    chars = list(text)
    oov = []
    ids = []
    for c in chars:
        if c in vocab:
            ids.append(vocab[c])
        else:
            if c not in oov:
                oov.append(c)
            ids.append(len(vocab) + oov.index(c))
    x = [vocab.get(c, UNK) for c in chars]
    return chars, x, ids, oov


@dataclass
class CharEditor:
    model: CharPointer
    vocab: dict
    meta: dict

    @classmethod
    def load(cls, directory=MODEL_DIR):
        directory = Path(directory)
        meta = json.loads((directory / "metadata.json").read_text(encoding="utf-8"))
        net = CharPointer(len(meta["vocab"]), meta["embedding"], meta["hidden"])
        net.load_state_dict(torch.load(directory / "weights.pt", map_location="cpu", weights_only=True))
        net.eval()
        return cls(net, meta["vocab"], meta)

    @torch.inference_mode()
    def generate(self, text):
        chars, x, ids, oov = encode_source(text, self.vocab)
        inv = {v: k for k, v in self.vocab.items()}
        source_grams = {text[i:i + NGRAM] for i in range(max(0, len(text) - NGRAM + 1))}
        enc, state, mask = self.model.encode(torch.tensor([x]), torch.tensor([len(x)]))
        src_ids = torch.tensor([ids])
        prev = torch.tensor([[BOS]])
        out, ended = [], False
        for _ in range(int(len(chars) * 1.4) + 8):
            dist, state = self.model.step(prev, state, enc, mask, src_ids, len(oov))
            ranked = dist[0, 0].argsort(descending=True)[:8].tolist()
            choice = None
            for index in ranked:
                if index == EOS:
                    choice = index
                    break
                token = inv[index] if index < len(inv) else oov[index - len(inv)]
                gram = ("".join(out) + token)[-NGRAM:]
                if len(gram) == NGRAM and gram not in source_grams and gram in "".join(out):
                    continue  # never repeat a 6-gram that the source does not contain
                choice = index
                break
            if choice is None or choice == EOS:
                ended = choice == EOS
                break
            token = inv[choice] if choice < len(inv) else oov[choice - len(inv)]
            out.append(token)
            prev = torch.tensor([[choice if choice < len(inv) else UNK]])
        return {"candidate": "".join(out), "terminated": ended}
