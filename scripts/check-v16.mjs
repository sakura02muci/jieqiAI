import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=file=>readFileSync('output/'+file,'utf8');
const lines=file=>read(file).trim().split(/\r?\n/).map(JSON.parse);
const layouts=new Set();
for(const name of ['belief','control','policy','policy-holdout']){
 const games=lines('v16-'+name+'/games.jgrl');
 const unique=new Set(games.map(g=>g.shuffle.layout));
 assert.equal(unique.size,games.length/2);
 for(const key of unique){assert.ok(!layouts.has(key));layouts.add(key);}
 const s=JSON.parse(read('v16-'+name+'/summary.json'));
 assert.equal(s.verified,games.length);
 assert.equal(s.errors.length,0);
 assert.ok(!s.reasons.time&&!s.reasons.forfeit);
}
assert.equal(layouts.size,140);
console.log('140 distinct layouts in four v16 matches');
const probes=lines('v16/probe.jsonl');
const totals=JSON.parse(read('v16/probe.json'));
assert.equal(probes.length,417);
for(const mode of ['prior','residual','focus','focusResidual','v9','v16b','v16s']){
 assert.deepEqual(totals[mode].hits,[1,3,10].map(k=>probes.filter(r=>r[mode].rank>0&&r[mode].rank<=k).length));
}
for(const source of ['fish','fish-replication']){
 const data=lines('v16/'+source+'.jsonl');
 const stats=JSON.parse(read('v16/'+source+'.json'));
 for(const r of data){
  assert.ok(r.possibilities.some(p=>p.mv===r.oracle));
  assert.ok(Math.abs(r.possibilities.reduce((s,p)=>s+p.p,0)-1)<1e-10);
  assert.ok(Math.abs(r.possibilities.reduce((s,p)=>s+(p.mv===r.actual?p.p:0),0)-r.expected)<1e-10);
  if(!r.unknown)assert.equal(r.best,r.oracle);
 }
 const one=data.filter(r=>r.unknown);
 assert.equal(one.length,stats[1].positions);
 assert.equal(one.filter(r=>r.split===r.actual).length,stats[1].splitHits);
 assert.equal(one.filter(r=>r.best===r.actual).length,stats[1].weightedHits);
 // Cluster bootstrap the position-weighted difference by paired layout.
 const clusters=new Map();
 for(const r of one){
  const pair=clusters.get(r.pair)??[0,0,0];
  pair[0]++;
  pair[1]+=Number(r.split===r.actual)-r.expected;
  pair[2]+=Number(r.best===r.actual)-r.expected;
  clusters.set(r.pair,pair);
 }
 const groups=[...clusters.values()];
 let seed=16017;
 function draw(){
  seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
  return groups[Math.floor((seed>>>0)*groups.length/4294967296)];
 }
 const samples=Array.from({length:10000},()=>{
  let n=0,s=0,b=0;
  for(let i=0;i<groups.length;i++){
   const [count,split,best]=draw();
   n+=count;s+=split;b+=best;
  }
  return [s/n,b/n];
 });
 console.log(source,groups.length,'layout clusters');
 for(const [i,key] of ['split','best'].entries()){
  const dist=samples.map(s=>s[i]).sort((a,b)=>a-b);
  console.log(key,[dist[249],dist[9749]]);
 }
}
