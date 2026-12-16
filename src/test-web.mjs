import test from 'node:test';
import assert from 'node:assert/strict';
import { action } from './server.mjs';
import { Learner,project } from './regret.mjs';
test('web game enforces player actions, projects moves and restores the original deal',async()=>{
  const a=await action({action:'new',human:1,mode:'v5',ms:150});
  assert.equal(a.legal.length,44);
  assert.equal(a.board.filter(x=>Math.abs(x)===8).length,30);
  assert.ok(!('layout' in a || 'pools' in a || 'seed' in a));
  const call=(action,ply,move)=>actionData({action,id:a.id,ply,move});
  const actionData=action;
  await assert.rejects(call('move',0,'b2b9=H:R'),/无效/);
  const b=await call('move',0,'b2b9');
  assert.match(b.history[0].code,/^b2b9=.:[AEHRCS]$/);
  await assert.rejects(call('move',0,'b2b9'),/变化/);
  const c=await call('think',1);
  assert.equal(c.turn,1);
  assert.ok(!c.history[1].code.includes(':') || c.history[1].code.endsWith(':?'));
  const d=await call('undo',2);
  assert.deepEqual(d.board,a.board);
  assert.deepEqual((await call('move',0,'b2b9')).history,b.history);
});
test('projection and noise correction separate E from D',()=>{
  assert.deepEqual(project([-2,0,0],1),[0,0.5,0.5]);
  const d=new Learner(2,'D'),e=new Learner(2,'E');
  for(const l of [d,e]) l.update([1,-1],[0,0]);
  assert.equal(d.floor,2);
  assert.equal(e.floor,1);
});
