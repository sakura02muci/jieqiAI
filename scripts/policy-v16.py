"""Residual 16-unit policy net. Same game split and sampled alternatives as v8."""

import json
import sys
from pathlib import Path

import torch
from torch import nn

torch.set_num_threads(4)
torch.manual_seed(81)
raw = torch.frombuffer(
    bytearray(Path(sys.argv[1]).read_bytes()), dtype=torch.uint8
).view(-1, 132)
game = raw[:, 128:].view(torch.int32).flatten()
x = raw[:, :128].view(torch.int16).int().view(-1, 8, 8)
train = (game % 10 != 0).nonzero().flatten()
valid = ((game > 0) & (game % 10 == 0)).nonzero().flatten()
assert (len(train), len(valid)) == (396306, 44062)
print("train", len(train), "valid", len(valid))
base = torch.tensor(json.loads(Path("src/policy-v8.json").read_text()))
embed = nn.EmbeddingBag(5101, 16, mode="sum")
nn.init.normal_(embed.weight, std=0.02)
head = nn.Linear(16, 1, bias=False)
opt = torch.optim.AdamW(list(embed.parameters()) + list(head.parameters()), lr=0.009)


def scores(rows):
    ids = x[rows]
    return base[ids].sum(2) + head(torch.relu(embed(ids.reshape(-1, 8)))).view(-1, 8)


def ce(logits):
    return -logits.log_softmax(1)[:, 0].mean()


best = float(ce(base[x[valid]].sum(2)))
print("baseline", best)
for epoch in range(8):
    if epoch in (3, 6):
        opt.param_groups[0]["lr"] *= 0.3
    for batch in train[torch.randperm(len(train))].split(4096):
        opt.zero_grad()
        ce(scores(batch)).backward()
        opt.step()
    with torch.no_grad():
        loss = float(ce(torch.cat([scores(b) for b in valid.split(4096)])))
        print(epoch + 1, loss)
        if loss < best:
            best = loss
            weights = torch.cat((embed.weight.flatten(), head.weight.flatten()))
            Path(sys.argv[2]).write_text(
                json.dumps(
                    [round(v, 7) for v in weights.tolist()], separators=(",", ":")
                )
                + "\n"
            )
