import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Game,Position} from '../vendor/jieqi/standard/reference/src/index.js';
import {run} from './v15-batch.mjs';
import {loadRows,mean,policy,features} from './v15-policy.mjs';

const dir=process.argv[2]??'output/fish15-validation';
const dev=process.argv[3]??'output/fish15-devdata';
const frozen=JSON.parse(readFileSync(dev+'/frozen.json'));
const sample=loadRows(dir,'fish15-test');
async function match(rows,name){
  const legal=rows.map(r=>Game.fromMoves(Position.start(),r.codes).legalDecisions());

  const target=mean(rows,r=>policy(r,name,frozen.threshold).nodes);
  const attempts=[];
  let limit=Math.ceil(target);
  for(let i=0;i<2;i++){
    const trial=await run('v15-'+limit,rows.map(r=>r.codes));
    trial.forEach((s,j)=>assert.ok(legal[j].includes(s.mv)));
    const nodes=mean(trial,s=>s.nodes);
    attempts.push({limit,nodes,trial});
    limit=Math.ceil(limit*target/nodes);
    if(limit===attempts[0].limit)break;
  }
  const best=attempts.reduce((a,b)=>Math.abs(b.nodes-target)<Math.abs(a.nodes-target)?b:a);
  console.log({name,target,limit:best.limit,nodes:best.nodes});
  return {target,limit:best.limit,attempts:attempts.map(({limit,nodes})=>({limit,nodes})),
    values:best.trial.map((v,i)=>({...v,round:rows[i].round,ply:rows[i].ply}))};
}
const controls={};
const stratified=process.argv.includes('--stratified');
if(stratified){
  for(const [k,f] of Object.entries(features)){
    for(const high of [false,true]){
      const group=sample.filter(r=>(f(r)>frozen.cuts[k])===high);
      controls[k+(high?'High':'Low')]=await match(group,'combined');
    }
  }
}else{
  for(const name of ['stable','ev','combined'])controls[name]=await match(sample,name);
}
writeFileSync(dir+(stratified?'/stratified':'/controls')+'.json',JSON.stringify(controls)+'\n',{flag:'wx'});
