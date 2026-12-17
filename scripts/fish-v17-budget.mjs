// Compare posterior-weighted node allocations for one unknown private loss.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {Game,Position} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';
import {responseViews} from '../src/belief-state.mjs';
import {run} from './v15-batch.mjs';

const read=file=>readFileSync(file,'utf8').trim().split(/\r?\n/).map(JSON.parse);
const games=new Map(read('output/fish14-budget/games.jgrl').map(g=>[+g.tags.round,g.moves]));
const rows=read('output/fish14-validation/rows.jsonl').filter(r=>r.unknown===1);
const old=new Map(read('output/v16/fish-replication.jsonl').map(r=>[r.round+':'+r.ply,r]));
const inputs=[],items=[];
for(const r of rows){
 const history=Game.fromMoves(Position.start(),games.get(r.round).slice(0,r.ply));
 const capturer=viewOf(history,-history.turn);
 const views=responseViews(capturer,viewOf);
 assert.ok(Math.abs(views.reduce((s,v)=>s+v.p,0)-1)<1e-10);
 const ids=views.map(v=>inputs.push(v.observed)-1);
 items.push({row:r,views:views.map((v,i)=>({...v,index:ids[i]}))});
}
const total=8000, pilot=800;
const uniform=await run('uniform-1200',items.flatMap(x=>x.views.map(v=>inputs[v.index])));
const proportional=[];
for(const item of items){
 const counts=item.views.map(v=>Math.max(500,Math.floor(total*v.p)));
 while(counts.reduce((a,b)=>a+b,0)>total){
  const i=counts.indexOf(Math.max(...counts));
  if(counts[i]<=500)break;
  counts[i]--;
 }
 let left=total-counts.reduce((a,b)=>a+b,0);
 for(let i=0;i<left;i++)counts[i%counts.length]++;
 proportional.push(counts);
}
const propJobs=items.flatMap((x,i)=>x.views.map((v,j)=>({index:v.index,n:proportional[i][j]})));
const propResults=await Promise.all([...new Set(propJobs.map(x=>x.n))].map(async n=>[n,await run('v15-'+n,propJobs.filter(x=>x.n===n).map(x=>inputs[x.index]))]));
const byNodes=new Map(propResults);
const adaptive=[];
for(const item of items){
 const result=await run('v15-'+pilot,item.views.map(v=>inputs[v.index]));
 const tally=new Map();
 result.forEach((r,i)=>tally.set(r.mv,(tally.get(r.mv)??0)+item.views[i].p));
 const majority=[...tally].sort((a,b)=>b[1]-a[1])[0][0];
 const uncertain=item.views.map((v,i)=>i).filter(i=>result[i].mv!==majority);
 const allocation=item.views.map(()=>pilot);
 let left=total-pilot*item.views.length;
 if(uncertain.length){
  const weight=uncertain.reduce((s,i)=>s+item.views[i].p,0);
  for(const i of uncertain)allocation[i]+=Math.floor(left*item.views[i].p/weight);
 }else{
  for(const i of item.views.map((_,i)=>i).sort((a,b)=>item.views[b].p-item.views[a].p)) {
   const add=Math.floor(left*item.views[i].p);
   allocation[i]+=add;
  }
 }
 while(allocation.reduce((a,b)=>a+b,0)<total)allocation[allocation.indexOf(Math.min(...allocation))]++;
 const refined=await Promise.all([...new Set(allocation)].map(async n=>[n,await run('v15-'+n,item.views.filter((_,i)=>allocation[i]===n).map(v=>inputs[v.index]))]));
 const searchResults=new Map();
 for(const [n,rs] of refined){
  let k=0;
  item.views.forEach((v,i)=>{if(allocation[i]===n)searchResults.set(i,rs[k++]);});
 }
 adaptive.push({pilot:result,final:[...searchResults.values()],allocation,searchResults});
}
function vote(views,results){
 const tally=new Map();results.forEach((r,i)=>tally.set(r.mv,(tally.get(r.mv)??0)+views[i].p));
 return [...tally].sort((a,b)=>b[1]-a[1])[0][0];
}
let uniformOffset=0;
const out=items.map((item,index)=>{
 const views=item.views;
 const uniformResults=uniform.slice(uniformOffset,uniformOffset+views.length);
 uniformOffset+=views.length;
 const propResultsFor=views.map((_,j)=>{
  const n=proportional[index][j];
  const chunk=byNodes.get(n);
  const same=propJobs.filter(x=>x.n===n);
  // Recover by stable per-strategy input index.
  return chunk[same.findIndex(x=>x.index===views[j].index)];
 });
 const adaptiveResults=adaptive[index].final;
 const actual=item.row.actual;
 const previous=old.get(item.row.round+':'+item.row.ply);
 assert.ok(previous);
 const singleExpected=previous.possibilities.reduce((s,b)=>s+(b.mv===actual?b.p:0),0);
 return {round:item.row.round,pair:item.row.pair,ply:item.row.ply,actual,
   views:views.map((v,i)=>({identity:v.identity,p:v.p,move:uniformResults[i].mv,uniformNodes:uniformResults[i].nodes,
     propMove:propResultsFor[i].mv,propNodes:propResultsFor[i].nodes,
     pilot:adaptive[index].pilot[i].mv,adaptiveMove:adaptiveResults[i].mv,adaptiveNodes:adaptiveResults[i].nodes})),
   singleExpected,
   uniform:vote(views,uniformResults),proportional:vote(views,propResultsFor),
   adaptive:vote(views,adaptiveResults),allocation:adaptive[index].allocation};
});
const stats={positions:out.length,layoutClusters:new Set(out.map(r=>r.pair)).size,totalNodes:total};
stats.singleExpected={hits:out.reduce((s,r)=>s+r.singleExpected,0),rate:out.reduce((s,r)=>s+r.singleExpected,0)/out.length};
for(const name of ['uniform','proportional','adaptive']){
 stats[name]={hits:out.reduce((s,r)=>s+Number(r[name]===r.actual),0),rate:out.reduce((s,r)=>s+Number(r[name]===r.actual),0)/out.length};
}
const clusters=new Map();
for(const r of out){
 const a=clusters.get(r.pair)??{count:0,uniform:0,proportional:0,adaptive:0};
 a.count++;for(const k of ['uniform','proportional','adaptive'])a[k]+=Number(r[k]===r.actual)-r.singleExpected;
 clusters.set(r.pair,a);
}
let seed=17123;
const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)/4294967296};
stats.paired95={};
for(const mode of ['uniform','proportional','adaptive']){
 const dist=[];
 for(let b=0;b<10000;b++){
  let n=0,d=0;
  const group=[...clusters.values()];
  for(let i=0;i<group.length;i++){const c=group[Math.floor(rand()*group.length)];n+=c.count;d+=c[mode];}
  dist.push(d/n);
 }
 dist.sort((a,b)=>a-b);stats.paired95[mode]=[dist[249],dist[9749]];
}
writeFileSync('output/v17-budget.jsonl',out.map(r=>JSON.stringify(r)).join('\n')+'\n');
writeFileSync('output/v17-budget.json',JSON.stringify(stats,null,2)+'\n');
console.log(stats);
