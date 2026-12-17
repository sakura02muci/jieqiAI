import {writeFileSync} from 'node:fs';
import {loadRows,mean,features,policy,coin,matchedProbability} from './v15-policy.mjs';

const dir=process.argv[2]??'output/fish15-devdata';
const rows=loadRows(dir,'fish15-develop');
const candidates=[.002,.005,.01,.02].map(threshold=>{
  const test=r=>policy(r,'combined',threshold);
  const nodes=mean(rows,r=>test(r).nodes);
  const p=matchedProbability(rows,nodes);
  const hit=mean(rows,r=>test(r).hit);
  return {threshold,nodes,p,hit,gain:hit-mean(rows,r=>coin(r,p).hit)};
});
const best=candidates.reduce((a,b)=>b.gain>a.gain?b:a);
const cuts=Object.fromEntries(Object.entries(features).map(([k,f])=>
  [k,rows.map(f).sort((a,b)=>a-b)[Math.floor((rows.length-1)/2)]]));
const frozen={n:rows.length,threshold:best.threshold,p:best.p,cuts,candidates};
console.log(frozen);
writeFileSync(dir+'/frozen.json',JSON.stringify(frozen,null,2)+'\n',{flag:'wx'});
