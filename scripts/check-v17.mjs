import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const rows=readFileSync('output/v17-budget.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
const stats=read('output/v17-budget.json');
const previous=readFileSync('output/v16/fish-replication.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse).filter(r=>r.unknown);
const previousByKey=new Map(previous.map(r=>[r.round+':'+r.ply,r]));
assert.equal(rows.length,116);
assert.equal(new Set(rows.map(r=>r.pair)).size,39);
for(const r of rows){
 assert.equal(r.allocation.reduce((a,b)=>a+b,0),8000);
 assert.equal(r.views.length,r.allocation.length);
 assert.ok(Math.abs(r.views.reduce((s,v)=>s+v.p,0)-1)<1e-10);
 const old=previousByKey.get(r.round+':'+r.ply);
 assert.ok(old);
 assert.ok(Math.abs(old.possibilities.reduce((s,v)=>s+(v.mv===r.actual?v.p:0),0)-r.singleExpected)<1e-10);
 for(const v of r.views)assert.ok(v.move&&v.propMove&&v.adaptiveMove&&v.uniformNodes>0&&v.propNodes>0&&v.adaptiveNodes>0);
}
for(const m of ['uniform','proportional','adaptive']){
 assert.ok(stats.paired95[m][0]<=stats.paired95[m][1]);
 assert.ok(Math.abs(stats[m].rate-stats[m].hits/116)<1e-12);
}
assert.equal(previous.length,116);
const top=previous.map(r=>[...r.possibilities].sort((a,b)=>b.p-a.p)[0]);
const map=top.reduce((s,v,i)=>s+Number(v.mv===previous[i].actual),0);
assert.equal(map,71);
console.log('verified 116 positions, 39 layout pairs and 8,000-node budgets');
console.log('posterior MAP at 8,000 nodes',map,'/',previous.length);
