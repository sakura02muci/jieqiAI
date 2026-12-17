// Paired diagnostics on previously used v15 puzzles. No fresh test-set claim.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {Game,Position,decisionCode} from '../vendor/jieqi/standard/reference/src/index.js';
import {prior,focusSearch} from '../src/focus.mjs';
import {search} from '../src/jep-ismcts.mjs';

const input='output/fish15-validation/rows.jsonl';
const rows=readFileSync(input,'utf8').trim().split(/\r?\n/).map(JSON.parse)
 .filter(r=>!r.duplicate&&r.darkCount+r.oppDarkCount>0);
assert.equal(rows.length,417);
const modes=['v9','v16s','v16b'];
const ranks=['prior','residual','focus','focusResidual',...modes];
const records=[];
const ms=Object.fromEntries(modes.map(m=>[m,0]));
for(const [i,r] of rows.entries()){
 const g=Game.fromMoves(Position.start(),r.codes);
 const legal=g.legalMoves(),target=r.reference.mv;
 const record={round:r.round,ply:r.ply,target,seed:16001+i};
 function log(name,moves,probes=0){
  assert.ok(g.legalDecisions().includes(moves[0]));
  record[name]={move:moves[0],rank:moves.indexOf(target)+1,probes};
 }
 for(const res of [false,true]){
  const all=prior(g.position,legal,res).map(e=>decisionCode(e.m));
  assert.ok(all.includes(target));
  log(res?'residual':'prior',all);
  const out=await focusSearch(g,{mode:res?'v16p':'v10',stop:()=>false,limit:1230,maxPlies:8});
  log(res?'focusResidual':'focus',out.root.length?out.root.map(e=>e.move):[out.move]);
 }
 // Rotate order to reduce warmup bias. Same root draws for each arm.
 for(let j=0;j<modes.length;j++){
  const mode=modes[(i+j)%modes.length],start=performance.now();
  const out=await search(g,r.codes,{mode,seed:record.seed,simulations:64,maxPlies:8});
  ms[mode]+=performance.now()-start;
  log(mode,out.root.length?out.root.filter(e=>e.visits).map(e=>e.move):[out.move],out.probes);
 }
 records.push(record);
}
const sum=f=>records.reduce((s,r)=>s+Number(f(r)),0);
const stats={input,count:records.length};
for(const name of ranks){
 stats[name]={
  hits:[1,3,10].map(k=>sum(r=>r[name].rank>0&&r[name].rank<=k)),
  covered:sum(r=>!!r[name].rank),probes:sum(r=>r[name].probes),
  meanMs:ms[name]?+(ms[name]/records.length).toFixed(3):undefined,
 };
}
for(const [a,b] of [['prior','residual'],['focus','focusResidual'],['v9','v16b'],['v16s','v16b']]){
 stats[a+'-to-'+b]={
   changed:sum(r=>r[a].move!==r[b].move),
   gained:sum(r=>r[a].rank!==1&&r[b].rank===1),
   lost:sum(r=>r[a].rank===1&&r[b].rank!==1),
 };
}
writeFileSync('output/v16/probe.jsonl',records.map(r=>JSON.stringify(r)).join('\n')+'\n');
writeFileSync('output/v16/probe.json',JSON.stringify(stats,null,2)+'\n');
console.log(stats);
