import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Game,Position,sideName} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf,search,determinize} from './jep-ismcts.mjs';
import {gate,rootPlan,tacticalOrder,tacticalValue} from './tactics.mjs';
import {action} from './server.mjs';

test('missed finish in v5 vs v3 round 1 now wins before pruning',async()=>{
  const first=readFileSync(new URL('../output/holdout-v3/games.jgrl',import.meta.url),'utf8')
    .trim().split('\n').map(s=>JSON.parse(s)).find(g=>g.tags.round==='1');
  const arbiter=Game.fromMoves(Position.start().setLayout(first.shuffle.layout),first.moves.slice(0,18));
  const view=viewOf(arbiter,arbiter.turn);
  const side=view.turn;
  const result=await search(view,view.history.map(e=>e.code),{mode:'v6',simulations:1});
  assert.equal(result.algorithm,'immediate');
  assert.equal(result.move,'c4c9');
  arbiter.play(result.move);
  assert.equal(arbiter.result.outcome,sideName(side)+'-win');
});

test('root screening preserves game and sampled opponent ordering ignores layout',()=>{
  const base=new Game();
  const before=base.position.toJPS();
  const plan=rootPlan(base,base.legalMoves());
  assert.equal(base.position.toJPS(),before);
  assert.ok(plan.length<=10 && plan.length>1);
  assert.ok(plan.every(r=>base.legalMoves().includes(r.m) && !r.loss));
  const a=determinize(base,[],111),b=determinize(base,[],123);
  const copy=a.position.clone();
  assert.deepEqual(tacticalOrder(a),tacticalOrder(b));
  assert.deepEqual(a.position,copy);
  assert.throws(()=>rootPlan(a,a.legalMoves()),/view/);
  // A side to move has first chance to capture. On the symmetric start
  // the tempo bonus should change sign when we swap the turn.
  const other=base.position.clone();
  other.turn=-1;
  assert.ok(tacticalValue(base.position)>0);
  assert.ok(Math.abs(tacticalValue(base.position)+tacticalValue(other))<1e-10);
});

test('gating uses two close choices and revelation uncertainty',()=>{
  const close=[{prior:500,uncertain:true},{prior:425}];
  assert.ok(gate(close,'v6'));
  assert.ok(!gate(close,'v6plain'));
  assert.ok(!gate([{prior:500},{prior:425}],'v6'));
  assert.ok(!gate([{prior:500,uncertain:true},{prior:320}],'v6'));
  assert.ok(gate([{prior:500},{prior:320}],'v6always'));
  assert.ok(!gate([{prior:500}],'v6always'));
});

test('a hidden capture cannot affect v6 recommendations for the uninformed side',async()=>{
  const run=async t=>{
    const view=viewOf(Game.fromMoves(Position.start(),['b2b9=H:'+t]),-1);
    return search(view,[view.history[0].code],{mode:'v6',seed:44,simulations:36});
  };
  assert.deepEqual(await run('R'),await run('S'));
});

test('gated and disabled searches share the same legal root',async()=>{
  const base=new Game();
  const run=mode=>search(base,[],{mode,seed:555,simulations:60});
  const gated=await run('v6'), plain=await run('v6plain');
  assert.ok(gated.local.rounds>=2);
  assert.equal(plain.local,null);
  assert.equal(gated.simulations,60);
  assert.equal(plain.simulations,60);
  assert.deepEqual(gated.root.map(r=>r.move).sort(),plain.root.map(r=>r.move).sort());
});

test('v6 web game opens as black with no layout in the response',async()=>{
  const s=await action({action:'new',mode:'v6',human:-1,ms:150});
  const r=await action({action:'think',id:s.id,ply:0});
  assert.equal(r.turn,-1);
  assert.equal(r.history.length,1);
  assert.ok(!r.history[0].code.includes(':')||r.history[0].code.endsWith(':?'));
  assert.ok(r.legal.length>0 && !('layout' in r));
});
