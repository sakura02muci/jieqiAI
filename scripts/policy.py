"""Fit a log-linear move prior against seven sampled legal alternatives."""
import json
import sys
from pathlib import Path
import torch
from torch import nn

torch.set_num_threads(4)
torch.manual_seed(81)
raw = torch.frombuffer(bytearray(Path(sys.argv[1]).read_bytes()), dtype=torch.uint8).view(-1, 132)
game = raw[:, 128:].view(torch.int32).flatten()
x = raw[:, :128].view(torch.int16).int().view(-1, 8, 8)
train = (game % 10 != 0).nonzero().flatten()
valid = ((game > 0) & (game % 10 == 0)).nonzero().flatten()
print('train, validation', len(train), len(valid))
w = nn.Parameter(torch.zeros(5101))
optimizer = torch.optim.AdamW([w], lr=0.08)
best = float('inf')
for epoch in range(12):
    if epoch in (4, 8):
        optimizer.param_groups[0]['lr'] *= 0.3
    for rows in train[torch.randperm(len(train))].split(4096):
        optimizer.zero_grad()
        logits = w[x[rows]].sum(2)
        (-logits.log_softmax(1)[:, 0].mean()).backward()
        optimizer.step()
    with torch.no_grad():
        logits = w[x[valid]].sum(2)
        loss = float(-logits.log_softmax(1)[:, 0].mean())
        if loss < best:
            best = loss
            Path(sys.argv[2]).write_text(json.dumps([round(v, 6) for v in w.tolist()], separators=(',', ':')) + '\n')
        print(epoch + 1, 'validation loss', loss)
