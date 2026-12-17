import test from 'node:test';
import assert from 'node:assert/strict';
import {coin,matchedProbability,mean,policy,stopAt} from '../scripts/v15-policy.mjs';

test('v15 only compares the first eligible iteration with its predecessor',()=>{
  const a={nodes:2999,mv:'a3a4',ev:.5};
  const b={nodes:3000,mv:'e3e4',ev:.51};
  const c={...b,nodes:9000};
  assert.deepEqual(stopAt([a,b,c],.02),{stable:false,ev:true,combined:false});
  assert.deepEqual(stopAt([{...b,nodes:2900},c],.02),{stable:true,ev:true,combined:true});
  assert.deepEqual(stopAt([a,{...b,mv:a.mv,ev:.625}],.125),{stable:true,ev:false,combined:false});
  assert.deepEqual(stopAt([b],.02),{stable:false,ev:false,combined:false});
});

test('v15 charges polling overhead and matches expected nodes, including early kills',()=>{
  const step={mv:'a3a4',ev:.5,nodes:3000};
  const row={reference:step,actual:step.mv,short:{...step,nodes:3200,completedNodes:3000},
    trajectory:{...step,nodes:16000,completedNodes:10000,steps:[{...step,nodes:2000},step]}};
  const kill={...step,nodes:650,completedNodes:650,kill:1,steps:[{...step,nodes:650}]};
  const rows=[row,{...row,trajectory:{...row.trajectory,steps:[step]}},{...row,short:kill,trajectory:kill}];
  const first=policy(row,'combined',.02);
  assert.equal(first.unused,200);
  assert.equal(policy(rows[2],'stable',.02).stop,0);
  const nodes=mean(rows,r=>policy(r,'stable',.02).nodes);
  const p=matchedProbability(rows,nodes);
  assert.ok(Math.abs(p-.5)<1e-12);
  assert.ok(Math.abs(mean(rows,r=>coin(r,p).nodes)-nodes)<1e-9);
});
