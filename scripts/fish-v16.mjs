// Use the v14 development positions, without supplying the responder's
// actual private observations or future moves to the predictor.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {Game,Position} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';
import {responseViews} from '../src/belief-state.mjs';
import {run} from './v15-batch.mjs';

const read=file=>readFileSync(file,'utf8').trim().split(/\r?\n/).map(JSON.parse);
const replicate=process.argv.includes('--replicate');
const file='output/v16/fish'+(replicate?'-replication':'');
const games=new Map(read(replicate?'output/fish14-budget/games.jgrl':'output/fish14-response/games.jgrl').map(g=>[+g.tags.round,g.moves]));
const rows=read(replicate?'output/fish14-validation/rows.jsonl':'output/fish14-study/rows.jsonl').filter(r=>r.unknown<=1);
const inputs=[];
const jobs=rows.map(({round,ply,unknown})=>{
 const history=Game.fromMoves(Position.start(),games.get(round).slice(0,ply));
 const capturer=viewOf(history,-history.turn);
 const views=responseViews(capturer,viewOf);
 assert.ok(Math.abs(views.reduce((s,x)=>s+x.p,0)-1)<1e-10);
 assert.equal(unknown,Number(!!views[0].identity));
 return views.map(({identity,p,observed})=>({identity,p,index:inputs.push(observed)-1}));
});
const responses=await run('v15-8000',inputs);
// Also split a single 8k budget equally across compatible types.
const split=responses.slice();
for(let n=2;n<=6;n++){
 const indices=jobs.filter(job=>job.length===n).flat().map(s=>s.index);
 const res=await run('v15-'+Math.floor(8000/n),indices.map(i=>inputs[i]));
 indices.forEach((id,i)=>{split[id]=res[i];});
}
const vote=weights=>[...weights].sort((a,b)=>b[1]-a[1])[0][0];
const out=jobs.map((job,i)=>{
 const {round,pair,ply,unknown,actual,fixed,samples}=rows[i];
 const weights=new Map(),cheap=new Map();
 let nodes=0,splitNodes=0,expectedNodes=0;
 const possibilities=job.map(({identity,p,index})=>{
  const {mv,nodes:n}=responses[index];
  const g=Game.fromMoves(Position.start(),inputs[index]);
  const other=split[index];
  assert.ok(g.legalDecisions().includes(mv)&&g.legalDecisions().includes(other.mv));
  cheap.set(other.mv,(cheap.get(other.mv)??0)+p);
  splitNodes+=other.nodes;
  expectedNodes+=p*n;
  nodes+=n;
  weights.set(mv,(weights.get(mv)??0)+p);
  return {identity,p,mv,nodes:n,split:other.mv,splitNodes:other.nodes};
 });
 const best=vote(weights);
 assert.ok(weights.has(fixed.mv));
 if(!unknown)assert.equal(best,fixed.mv);
 return {round,pair,ply,unknown,actual,oracle:fixed.mv,single:samples?.[0].fixed.mv,best,
   expected:weights.get(actual)??0,expectedNodes,split:vote(cheap),splitNodes,
   nodes,distinct:weights.size,possibilities};
});
const stats={};
for(const k of [0,1]){
 const subset=out.filter(r=>r.unknown===k);
 const total=f=>subset.reduce((s,r)=>s+Number(f(r)),0);
 stats[k]={positions:subset.length,searches:total(r=>r.possibilities.length),
   different:total(r=>r.distinct>1),meanNodes:total(r=>r.nodes)/subset.length,
   singleHits:replicate?undefined:total(r=>r.single===r.actual),
   expectedSingleHits:total(r=>r.expected),meanSingleNodes:total(r=>r.expectedNodes)/subset.length,
   splitHits:total(r=>r.split===r.actual),meanSplitNodes:total(r=>r.splitNodes)/subset.length,
   weightedHits:total(r=>r.best===r.actual),
   trueViewHits:total(r=>r.oracle===r.actual),weightedMatchesTrueView:total(r=>r.best===r.oracle)};
}
writeFileSync(file+'.jsonl',out.map(r=>JSON.stringify(r)).join('\n')+'\n');
writeFileSync(file+'.json',JSON.stringify(stats,null,2)+'\n');
console.log(stats);
