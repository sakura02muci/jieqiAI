import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {loadRows,mean,policy,score,coin,matchedProbability,features} from './v15-policy.mjs';

const dir=process.argv[2]??'output/fish15-validation';
const dev=process.argv[3]??'output/fish15-devdata';
const {threshold,p,cuts}=JSON.parse(readFileSync(dev+'/frozen.json'));
const rows=loadRows(dir,'fish15-test');
const controls=JSON.parse(readFileSync(dir+'/controls.json'));
const names=['combined','stable','ev'];
const pMatched=matchedProbability(rows,controls.combined.target);
for(const [i,r] of rows.entries()){
  r.fixed8=score(r,r.fixed);
  r.random=coin(r,p);
  r.matched=coin(r,pMatched);
  r.long=score(r,r.trajectory);
  for(const name of names){
    const v=controls[name].values[i];
    assert.ok(v.round===r.round && v.ply===r.ply);
    r[name]=policy(r,name,threshold);
    r[name+'Uniform']=score(r,v);
  }
}
for(const name of names)assert.equal(mean(rows,r=>r[name].nodes),controls[name].target);

// Resample whole paired layouts, then divide by the number of sampled positions.
function contrast(data,a,b){
  const delta=r=>r[a].hit-r[b].hit;
  const groups=[...Map.groupBy(data,r=>r.pair).values()]
    .map(g=>[g.reduce((s,r)=>s+delta(r),0),g.length]);
  const samples=[];
  let state=151217;
  for(let i=0;i<10000;i++){
    let total=0,n=0;
    for(let j=0;j<groups.length;j++){
      state=(Math.imul(1664525,state)+1013904223)>>>0;
      const [v,k]=groups[Math.floor(groups.length*state/2**32)];
      total+=v;n+=k;
    }
    samples.push(total/n);
  }
  samples.sort((x,y)=>x-y);
  return {delta:mean(data,delta),ci:[samples[249],samples[9749]],
    relativeCost:mean(data,r=>r[a].nodes)/mean(data,r=>r[b].nodes)-1};
}
function describe(data){
  const metrics={};
  for(const name of [...names,...names.map(n=>n+'Uniform'),'fixed8','random','matched','long']){
    metrics[name]=Object.fromEntries(Object.keys(data[0][name]).map(k=>[k,mean(data,r=>r[name][k])]));
  }
  const vsUniform=Object.fromEntries(names.map(n=>[n,contrast(data,n,n+'Uniform')]));
  return {n:data.length,pairs:new Set(data.map(r=>r.pair)).size,metrics,vsUniform,
    vsRandom:contrast(data,'combined','random'),vsMatched:contrast(data,'combined','matched')};
}
const all=describe(rows);
const groups={dark:describe(rows.filter(r=>r.darkCapture)),ordinary:describe(rows.filter(r=>!r.darkCapture))};
for(const [k,f] of Object.entries(features)){
  groups[k+'Low']=describe(rows.filter(r=>f(r)<=cuts[k]));
  groups[k+'High']=describe(rows.filter(r=>f(r)>cuts[k]));
}
// Post-hoc checks. Do not change the prespecified decision.
const local=JSON.parse(readFileSync(dir+'/stratified.json'));
const sensitivity={};
for(const [name,control] of Object.entries(local)){
  const k=name.replace(/Low$|High$/,'');
  const subset=rows.filter(r=>(features[k](r)>cuts[k])===name.endsWith('High'));
  assert.equal(control.values.length,subset.length);
  subset.forEach((r,i)=>{
    const v=control.values[i];
    assert.ok(r.round===v.round && r.ply===v.ply);
    r.local=score(r,v);
  });
  sensitivity[name]=contrast(subset,'combined','local');
}
for(const name of names){
  const prob=matchedProbability(rows,controls[name].target);
  for(const r of rows)r.coin=coin(r,prob);
  sensitivity[name+'VsCoin']={prob,...contrast(rows,name,'coin')};
}
sensitivity.unique=contrast(rows.filter(r=>!r.duplicate),'combined','combinedUniform');
console.log('Sensitivity',sensitivity);
const audit={games:new Set(rows.map(r=>r.round)).size,duplicates:rows.filter(r=>r.duplicate).length,
  noGate:rows.filter(r=>r.trajectory.steps.every(s=>s.nodes<3000)).length,
  lateStop:rows.filter(r=>r.short.returned).length,
  maxDistance:Math.max(...rows.map(r=>Math.abs(r.ply-r.target))),
  referenceKills:rows.filter(r=>r.reference.kill!=null).length,
  saved:rows.filter(r=>r.combined.hit>r.combinedUniform.hit).length,
  lost:rows.filter(r=>r.combined.hit<r.combinedUniform.hit).length};
const main=all.vsUniform.combined;
const eligible=main.ci[0]>0 && Math.abs(main.relativeCost)<=.01;
console.log({threshold,p,pMatched,cuts,audit,eligible});
console.table(all.metrics);
console.log(all.vsUniform,all.vsRandom,all.vsMatched);
for(const [k,g] of Object.entries(groups))
  console.log(k,g.n,g.metrics.combined.hit,g.metrics.combinedUniform.hit,g.vsUniform.combined);
writeFileSync(dir+'/analysis.json',JSON.stringify({threshold,p,pMatched,cuts,audit,eligible,all,groups,sensitivity},null,2)+'\n');
