import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {loadRows,score,policy} from './v15-policy.mjs';

const dir=process.argv[2]??'output/fish15-replication';
const rows=loadRows(dir,'fish15-replica');
function summarize(g){
  const t=[g.length,0,0,0,0,0,0,0];
  for(const r of g){
    const a=policy(r,'stable',0);
    const b=score(r,r.short), c=score(r,r.trajectory);
    t[1]+=a.nodes; t[2]+=b.nodes; t[3]+=c.nodes;
    t[4]+=a.hit; t[5]+=b.hit; t[6]+=c.hit; t[7]+=a.stop;
  }
  return t;
}
function compare([n,stableNodes,shortNodes,longNodes,a,b,c,stop]){
  const p=(longNodes-stableNodes)/(longNodes-shortNodes);
  assert.ok(p>=0 && p<=1);
  const expected=p*b+(1-p)*c;
  return {n,p,stop:stop/n,nodes:stableNodes/n,stable:a/n,random:expected/n,delta:(a-expected)/n};
}
function bootstrap(subset){
  const clusters=Array.from(Map.groupBy(subset,r=>r.pair).values(),summarize);
  const draws=[];
  let state=151218;
  for(let i=0;i<10000;i++){
    const sum=Array(8).fill(0);
    for(let j=0;j<clusters.length;j++){
      state=(Math.imul(1664525,state)+1013904223)>>>0;
      const picked=clusters[Math.floor(clusters.length*state/2**32)];
      for(let k=0;k<sum.length;k++)sum[k]+=picked[k];
    }
    draws.push(compare(sum).delta);
  }
  draws.sort((x,y)=>x-y);
  return {layouts:clusters.length,...compare(summarize(subset)),ci:[draws[249],draws[9749]]};
}
const result={all:bootstrap(rows),unique:bootstrap(rows.filter(r=>!r.duplicate)),
  dark:bootstrap(rows.filter(r=>r.darkCapture)),ordinary:bootstrap(rows.filter(r=>!r.darkCapture))};
console.log(result);
writeFileSync(dir+'/analysis.json',JSON.stringify(result,null,2)+'\n');
