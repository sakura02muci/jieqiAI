// v12/v13. Opponent chooses a reply without observing our capture.
// We observe the reply, public reveal and private identity before acting.
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {solveLocal} from '../src/regret.mjs';
const dir=process.argv[2]??'output/fish11-replay';
const rows=readFileSync(dir+'/trace.jsonl','utf8').trim().split('\n').map(JSON.parse);
const sum=a=>a.reduce((a,b)=>a+b,0);
const avg=a=>sum(a)/a.length;
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,`${x} != ${y}`);
function distribution(values) {
  near(sum(values.map(v=>v.p)),1);
  return rng=>{
    let u=rng();
    for(const v of values) if((u-=v.p)<0)return v;
    return values.at(-1);
  };
}
function build(c) {
  const replies=c.replies.map(({move,branches})=>{
    let exact=0, gain=0;
    const byId={};
    for(const b of branches) {
      const pooled=b.rows[0][1].map((_,i)=>sum(b.rows.map(([p,q])=>p*q[i])));
      const informed=sum(b.rows.map(([p,q])=>p*Math.max(...q)));
      near(informed-Math.max(...pooled),b.gain);
      exact+=b.p*informed;
      gain+=b.p*b.gain;
      b.rows.forEach(([p,q],i)=>{
        const id=b.ids[i];
        (byId[id]??=[]).push({key:[move,b.reveal,id].join('/'),p:b.p*p,q,actions:q.map((_,j)=>j)});
      });
    }
    const ids=Object.entries(byId).map(([id,x])=>({id,p:sum(x.map(o=>o.p))}));
    const sample={};
    for(const {id,p} of ids) sample[id]=distribution(byId[id].map(o=>({...o,p:o.p/p})));
    return {exact,ids,sample,gain};
  });
  near(replies[0].gain,c.gain);
  // Reconstruct joint mass from the public-first tables. Capture is common
  // to both counterfactual replies. Neither root action sees that draw.
  const ids=replies[0].ids;
  for(const {id,p} of ids) near(p,replies[1].ids.find(x=>x.id===id)?.p);
  const capture=distribution(ids);
  return {cost:replies.map(r=>r.exact),draw(rng){
    const {id}=capture(rng);
    return replies.map(r=>r.sample[id](rng));
  }};
}
const cases=rows.flatMap(r=>r.cases).filter(c=>c.replies.length===2).map(build);
assert.ok(cases.length);
const seeds=8, results=[];
for(const iterations of [8,32,128]) {
  const trials={C:[],E:[]},time={C:0,E:0};
  for(const [i,c] of cases.entries())for(let s=0;s<seeds;s++){
    let state=(0xdec172+Math.imul(i+1,1456789)+s*123457)>>>0;
    const rng=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    const worlds=Array.from({length:2*iterations},()=>c.draw(rng));
    for(const method of (s%2?['C','E']:['E','C'])){
      let k=0;
      const t=performance.now();
      const out=await solveLocal({method,actions:[0,1],iterations,stop:()=>false,
        sample:()=>worlds[k++],play:(x,a)=>Array.isArray(x)?x[a]:{value:x.q[a]},
        replies:x=>x.actions,key:x=>x.key,payoff:x=>1-x.value});
      time[method]+=performance.now()-t;
      assert.equal(k,worlds.length);
      near(sum(out.policy),1);
      const best=Math.min(...c.cost);
      // Loss of the opponent's linearly averaged root strategy against an
      // exact informed response. This is not whole-game exploitability.
      trials[method].push(sum(out.policy.map((p,j)=>p*(c.cost[j]-best))));
    }
  }
  const diff=trials.C.map((v,i)=>v-trials.E[i]);
  results.push({iterations,meanLossC:avg(trials.C),meanLossE:avg(trials.E),
    betterE:diff.filter(d=>d>1e-10).length,betterC:diff.filter(d=>d< -1e-10).length,
    meanMsC:time.C/diff.length,meanMsE:time.E/diff.length});
}
const summary={cases:cases.length,seeds,results};
console.log(summary);
writeFileSync(dir+'/solvers.json',JSON.stringify(summary,null,2)+'\n');
