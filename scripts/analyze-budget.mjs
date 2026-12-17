import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const dir=process.argv[2]??'output/fish14-validation';
const source=process.argv[3]??'output/fish14-budget';
const rows=readFileSync(dir+'/rows.jsonl','utf8').trim().split('\n').map(JSON.parse);
const timeout=new Set(JSON.parse(readFileSync(source+'/match.json')).results.filter(r=>r.reason==='time').map(r=>r.pair));
const sum=a=>a.reduce((s,x)=>s+x,0);
const keys=['fixed','adaptive','uniform',...(rows[0].adjusted?['adjusted']:[])];
const check=rows[0].adjusted?'adjusted':'uniform';
const totals=Object.fromEntries(keys.map(k=>[k,sum(rows.map(r=>r[k].nodes))]));
assert.ok(Math.abs(totals[check]/totals.adaptive-1)<0.01);
assert.ok(rows.every(r=>r.uniform.limit===Math.ceil(totals.adaptive/rows.length)));
function stats(data,k){
  const nodes=sum(data.map(x=>x[k].nodes));
  return {n:data.length,limit:data[0]?.[k].limit,nodes,avgNodes:nodes/data.length,
    agree:data.filter(x=>x.deep.mv===x[k].mv).length,
    hit:data.filter(x=>x.actual===x[k].mv).length};
}
function contrast(data,k){
  const groups=Object.values(Object.groupBy(data,r=>r.pair));
  const delta=x=>+(x.adaptive.mv===x.deep.mv)- +(x[k].mv===x.deep.mv);
  const clusters=groups.map(g=>[sum(g.map(delta)),g.length]);
  const boot=[];
  let state=14177;
  for(let i=0;i<10000;i++){
    let d=0,n=0;
    for(let j=0;j<clusters.length;j++){
      state=(Math.imul(1664525,state)+1013904223)>>>0;
      const [x,y]=clusters[Math.floor(state*clusters.length/4294967296)];
      d+=x;n+=y;
    }
    boot.push(d/n);
  }
  boot.sort((a,b)=>a-b);
  return {n:data.length,pairs:groups.length,diff:sum(data.map(delta))/data.length,approx95:[boot[250],boot[9750]],
    changes:data.filter(x=>x.adaptive.mv!==x[k].mv).length,gain:data.filter(x=>delta(x)>0).length,
    loss:data.filter(x=>delta(x)<0).length};
}
const stable=rows.filter(r=>r.adaptive.stop);
// Extra ablation. Integrate out a random coin for "continue" at the same
// expected total node count. Refit its probability inside each bootstrap draw.
function randomControl(data){
  const aggregate=g=>[g.length,...['short','long','adaptive'].flatMap(k=>[
    sum(g.map(x=>x[k].nodes)),g.filter(x=>x[k].mv===x.deep.mv).length])];
  const estimate=([n,s,sh,l,lh,a,ah])=>{
    const p=(a-s)/(l-s);
    assert.ok(p>=0&&p<=1);
    const expected=(1-p)*sh+p*lh;
    return {p,expected,rate:expected/n,difference:(ah-expected)/n};
  };
  const clusters=Object.values(Object.groupBy(data,r=>r.pair)).map(aggregate);
  let seed=14177;
  const diffs=[];
  for(let i=0;i<10000;i++){
    const draw=Array(7).fill(0);
    for(let j=0;j<clusters.length;j++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const c=clusters[Math.floor(seed*clusters.length/4294967296)];
      c.forEach((v,k)=>draw[k]+=v);
    }
    diffs.push(estimate(draw).difference);
  }
  diffs.sort((a,b)=>a-b);
  return {...estimate(aggregate(data)),approx95:[diffs[250],diffs[9750]],
    short:stats(data,'short'),long:stats(data,'long')};
}
const result={random:randomControl(rows),positions:rows.length,pairs:new Set(rows.map(r=>r.pair)).size,
  timeoutPairs:[...timeout],methods:Object.fromEntries(keys.map(k=>[k,stats(rows,k)])),
  adaptiveVs:Object.fromEntries(keys.filter(k=>k!=='adaptive').map(k=>[k,contrast(rows,k)])),
  excludeTimeoutPairs:contrast(rows.filter(r=>!timeout.has(r.pair)),check),
  unique:contrast(rows.filter(r=>!r.duplicate),check),
  stop:contrast(stable,check),continue:contrast(rows.filter(x=>x.adaptive.stop===false),check),
  noCheck:rows.filter(x=>x.adaptive.stop===null).length,
  maxExtraNodes:Math.max(...stable.map(x=>x.adaptive.nodes-x.adaptive.steps.find(s=>s.nodes>=3000).nodes))};
writeFileSync(dir+'/analysis.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
