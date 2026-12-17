import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const dir=process.argv[2]??'output/fish14-study';
const rows=readFileSync(dir+'/rows.jsonl','utf8').trim().split('\n').map(JSON.parse);
const sum=a=>a.reduce((s,x)=>s+x,0);
const avg=a=>a.length?sum(a)/a.length:null;
for(const r of rows){
  const votes=r.samples.map(s=>s.fixed.mv);
  const count=m=>votes.filter(x=>x===m).length;
  const vote=votes.reduce((a,b)=>count(a)>=count(b)?a:b);
  r.picks={};
  for(const [name,x] of [['base',r.capturer],['opp',r.samples[0]]]){
    r.picks[name+'Static']=x.static;
    for(const k of ['d1','d3','fixed']) r.picks[name+k]=x[k].mv;
  }
  Object.assign(r.picks,{vote,player:r.fixed.mv,deep:r.deep.mv});
  const steps=r.fixed.steps;
  r.unstable=steps.length>1?steps.at(-2).mv!==r.fixed.mv:null;
  r.other=steps.at(-1).other;
  if(r.other)assert.ok(r.other.gap>=0);
  r.diff=r.fixed.mv!==r.deep.mv;
}
const accuracy=data=>({n:data.length,...Object.fromEntries(Object.keys(rows[0].picks)
  .map(k=>[k,data.filter(r=>r.picks[k]===r.actual).length]))});
const hit=(r,k)=>Number(r.picks[k]===r.actual);
const groups=Object.values(Object.groupBy(rows,x=>x.pair));
const draws=10000;
function interval(stat){
  let state=14001;
  const pick=()=>Math.floor(((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)*groups.length);
  const boot=[];
  for(let i=0;i<draws;i++){
    const sample=[];
    for(let j=0;j<groups.length;j++)sample.push(...groups[pick()]);
    const result=stat(sample);
    if(result!==null)boot.push(result);
  }
  boot.sort((a,b)=>a-b);
  return {estimate:stat(rows),approx95:[.025,.975].map(p=>boot[Math.floor(p*boot.length)]),draws:boot.length};
}
function delta(a,b){
  const d=r=>hit(r,a)-hit(r,b);
  return {...interval(data=>avg(data.map(d))),gain:rows.filter(r=>d(r)>0).length,loss:rows.filter(r=>d(r)<0).length};
}
const stable=(data,b)=>data.filter(r=>r.unstable===b);
const rate=data=>avg(data.map(r=>+r.diff));
const describe=data=>({n:data.length,differ:data.filter(r=>r.diff).length,rate:rate(data),
  previousSupported:data.filter(r=>r.fixed.steps.at(-2)?.mv===r.deep.mv).length,
  otherAvailable:data.filter(r=>r.other).length,otherSupported:data.filter(r=>r.other?.mv===r.deep.mv).length});
const results={positions:rows.length,layouts:groups.length,red:rows.filter(r=>r.view==='red').length,
  accuracy:accuracy(rows),unique:accuracy(rows.filter(r=>!r.duplicate)),unknown:accuracy(rows.filter(r=>r.unknown)),
  forced:rows.filter(r=>r.legal===1).length,
  nodes:Object.fromEntries(['d1','d3','fixed','vote'].map(k=>[k,avg(rows.map(r=>
    k==='vote'?sum(r.samples.map(s=>s.fixed.nodes)):r.samples[0][k].nodes))])),
  effects:{viewD3:delta('oppd3','based3'),depthOpp:delta('oppd3','oppd1'),depthBase:delta('based3','based1'),
    viewFixed:delta('oppfixed','basefixed'),voting:delta('vote','oppfixed'),searchVsStatic:delta('oppfixed','oppStatic')},
  stability:{all:describe(rows),stable:describe(stable(rows,false)),unstable:describe(stable(rows,true)),
    insufficient:describe(stable(rows,null)),gap:interval(data=>{
      const a=rate(stable(data,true)),b=rate(stable(data,false));
      return a===null||b===null?null:a-b;
    })}};
writeFileSync(dir+'/analysis.json',JSON.stringify(results,null,2)+'\n');
console.log(results);
