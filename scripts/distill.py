"""Distill Fish self-play values into an independent CPU evaluator."""
import json
import sys
from pathlib import Path
import torch
from torch import nn

torch.set_num_threads(5)
torch.manual_seed(172)
data = torch.frombuffer(bytearray(Path(sys.argv[1]).read_bytes()), dtype=torch.uint8).view(-1, 256)
ids = data[:, :192].view(torch.int16)
ids = ids[:, :int((ids != 0).sum(1).max())].int()
fields = data[:, 192:].view(torch.float32).contiguous()
x = fields[:, :12]
teacher, outcome = fields[:, 12].sigmoid(), fields[:, 13]
target = teacher * 0.90 + outcome * 0.10
validation = fields[:, 14] % 10 == 0
train = (~validation).nonzero().flatten()
valid = validation.nonzero().flatten()
print('train, validation', len(train), len(valid))
embedding = nn.EmbeddingBag(1025, 32, mode='sum', padding_idx=0)
nn.init.normal_(embedding.weight, std=0.025)
embedding.weight.data[0].zero_()
material, head = nn.Linear(12, 32), nn.Linear(32, 1)
params = list(nn.ModuleList([embedding, material, head]).parameters())
optimizer = torch.optim.AdamW(params, lr=0.012)
loss = nn.BCEWithLogitsLoss()

def logits(index):
    return head(torch.relu(embedding(ids[index]) + material(x[index]))).flatten()

def save(path):
    values = [embedding.weight, material.weight.T, material.bias, head.weight, head.bias]
    Path(path).write_text(json.dumps([round(w, 7) for v in values for w in v.detach().flatten().tolist()], separators=(',', ':')) + '\n')

best = float('inf')
for epoch in range(18):
    if epoch in (9, 14):
        optimizer.param_groups[0]['lr'] *= 0.35
    for rows in train[torch.randperm(len(train))].split(2048):
        optimizer.zero_grad()
        loss(logits(rows), target[rows]).backward()
        optimizer.step()
    with torch.no_grad():
        pred = torch.cat([logits(rows) for rows in valid.split(4096)]).sigmoid()
        mse = (pred - teacher[valid]).square().mean().item()
        brier = (pred - outcome[valid]).square().mean().item()
        if mse < best:
            best = mse
            save(sys.argv[2])
        print(f'{epoch+1} teacher_rmse={mse**0.5:.6f} result_brier={brier:.6f} sample={pred[0]:.7f}')
print('validation first index', int(valid[0]), 'mean score', float(outcome[valid].mean()))
