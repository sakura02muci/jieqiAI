"""Fit comparable v7-compatible and v16 belief-aware value models."""

import json, sys
from pathlib import Path
import torch
from torch import nn

mode, source, dest = sys.argv[1:4]
assert mode in ("baseline32", "wide64", "belief64")
torch.set_num_threads(5)
torch.manual_seed(172)
stride = 256 if mode == "baseline32" else 352
record = torch.frombuffer(bytearray(Path(source).read_bytes()), dtype=torch.uint8).view(
    -1, stride
)
ids = record[:, :192].view(torch.int16)
ids = ids[:, : int((ids != 0).sum(1).max())].int()
fields = record[:, 192:].view(torch.float32).contiguous()
if mode == "baseline32":
    x = fields[:, :12]
    score, outcome, game = fields[:, 12], fields[:, 13], fields[:, 14]
    hidden = 32
    extra = 0
else:
    extra = 12 if mode == "belief64" else 0
    x = torch.cat((fields[:, :12], fields[:, 12:24]), 1) if extra else fields[:, :12]
    score, outcome, game = fields[:, 36], fields[:, 37], fields[:, 38]
    hidden = 64
    assert torch.isfinite(score).all() and score.abs().max() <= 82
    assert outcome.min() >= 0 and outcome.max() <= 1
teacher = score.sigmoid()
target = teacher * 0.9 + outcome * 0.1
assert game.min() == 1 and game.max() == 6000 and game.unique().numel() == 6000
assert torch.equal(outcome * 2, (outcome * 2).round())
valid = game.long() % 10 == 0
train = ~valid
assert int(valid.sum()) == 45790 and int(train.sum()) == 413055
print(
    {
        "mode": mode,
        "train": int(train.sum()),
        "validation": int(valid.sum()),
        "features": int(x.shape[1]),
        "hidden": hidden,
    }
)
embedding = nn.EmbeddingBag(1025, hidden, mode="sum", padding_idx=0)
nn.init.normal_(embedding.weight, std=0.025)
embedding.weight.data[0].zero_()
material, head = nn.Linear(12 + extra, hidden), nn.Linear(hidden, 1)
opt = torch.optim.AdamW(
    list(embedding.parameters())
    + list(material.parameters())
    + list(head.parameters()),
    lr=0.012,
)
loss = nn.BCEWithLogitsLoss()


def logits(index):
    return head(torch.relu(embedding(ids[index]) + material(x[index]))).flatten()


def save(path):
    vals = [embedding.weight, material.weight.T, material.bias, head.weight, head.bias]
    obj = {
        "format": mode,
        "hidden": hidden,
        "material": 12 + extra,
        "weights": [round(w, 7) for p in vals for w in p.detach().flatten().tolist()],
    }
    Path(path).write_text(json.dumps(obj, separators=(",", ":")) + "\n")


if hidden == 64:
    torch.manual_seed(172)
best = float("inf")
for epoch in range(18):
    if epoch in (9, 14):
        opt.param_groups[0]["lr"] *= 0.35
    for batch in (
        train.nonzero().flatten()[torch.randperm(int(train.sum()))].split(2048)
    ):
        opt.zero_grad()
        loss(logits(batch), target[batch]).backward()
        opt.step()
    with torch.no_grad():
        pred = torch.cat(
            [logits(b) for b in valid.nonzero().flatten().split(4096)]
        ).sigmoid()
        rmse = ((pred - teacher[valid]).square().mean().item()) ** 0.5
        brier = (pred - outcome[valid]).square().mean().item()
        calibration = (pred.mean() - outcome[valid].mean()).item()
        if rmse < best:
            best = rmse
            save(dest)
        print(
            f"{epoch+1:02} rmse={rmse:.6f} brier={brier:.6f} calibration={calibration:+.6f}"
        )
