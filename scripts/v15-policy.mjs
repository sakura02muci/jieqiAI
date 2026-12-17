import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export const mean=(rows,f)=>rows.reduce((n,r)=>n+f(r),0)/rows.length;
export const features={
  entropy:r=>r.ownEntropy,
  darkRatio:r=>r.darkCount/15,
  losses:r=>r.unknownLosses,
};
export function loadRows(dir,seed){
  assert.equal(JSON.parse(readFileSync(dir+'/meta.json')).seed,seed);
  return readFileSync(dir+'/rows.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
}

export function stopAt(steps,threshold){
  const i=steps.findIndex(s=>s.nodes>=3000);
  const stable=i>0 && steps[i].mv===steps[i-1].mv;
  const ev=i>0 && Math.abs(steps[i].ev-steps[i-1].ev)<threshold;
  return {stable,ev,combined:stable && ev};
}

export function score(r,a){
  return {nodes:a.nodes,unused:a.nodes-a.completedNodes,kill:+(a.kill!=null),
    hit:+(a.mv===r.reference.mv),actual:+(a.mv===r.actual)};
}

export function policy(r,name,threshold){
  const stop=stopAt(r.trajectory.steps,threshold)[name];
  assert.equal(typeof stop,'boolean');
  return {...score(r,stop?r.short:r.trajectory),stop:+stop};
}

export function coin(r,p){
  const a=score(r,r.short),b=score(r,r.trajectory);
  return {...Object.fromEntries(Object.keys(a).map(k=>[k,p*a[k]+(1-p)*b[k]])),
    stop:r.trajectory.steps.some(s=>s.nodes>=3000)?p:0};
}

export function matchedProbability(rows,target){
  const long=mean(rows,r=>r.trajectory.nodes);
  const p=(long-target)/(long-mean(rows,r=>r.short.nodes));
  assert.ok(p>=0 && p<=1);
  return p;
}
