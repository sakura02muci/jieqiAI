import test from 'node:test';
import assert from 'node:assert/strict';
import {Game,Position} from '../vendor/jieqi/standard/reference/src/index.js';
import {search,viewOf,actorPosition,determinize} from './jep-ismcts.mjs';
import {redPayoff} from './ismcts-v9.mjs';
import {neural} from './neural.mjs';
import {outcomes,prior} from './focus.mjs';
import {choose} from './expert.mjs';
import {action} from './server.mjs';

test('student reproduces validation prediction, reveal weights and public policy',()=>{
  const g=new Game();
  assert.ok(Math.abs((neural(g.position)+1)/2-0.5316042)<1e-6);
  const rows=prior(g.position,g.legalMoves());
  assert.ok(Math.abs(rows.reduce((s,r)=>s+r.p,0)-1)<1e-9);
  const reveals=outcomes(g.position,rows[0].m);
  assert.equal(reveals.length,6);
  assert.equal(reveals.find(r=>r.type===7).p,5/15);
});

test('sampled private pools match replay for both players after captures',()=>{
  const original=Game.fromMoves(Position.start(),['b2b9=H:R','h7h0=A:C']);
  for(const side of [1,-1]){
    const player=viewOf(original,side);
    const world=determinize(player,player.history.map(e=>e.code),92);
    assert.throws(()=>neural(world.position));
    for(const actor of [1,-1]) {
      assert.equal(actorPosition(world,actor).toJPS(),viewOf(world,actor).position.toJPS());
    }
  }
});

test('v10 and corrected v9 cannot use the identity hidden from Black',async()=>{
  for(const mode of ['v10','v9']) {
    const run=async t=>{
      const v=viewOf(Game.fromMoves(Position.start(),['b2b9=H:'+t]),-1);
      const before=v.position.toJPS();
      const r=await search(v,v.history.map(e=>e.code),{mode,seed:554,simulations:96});
      assert.ok(v.legalDecisions().includes(r.move));
      assert.equal(before,v.position.toJPS());
      return r;
    };
    assert.deepEqual(await run('R'),await run('S'));
  }
  assert.deepEqual(['red-win','draw','black-win'].map(redPayoff),[1,0,-1]);
});

test('v10 combines both samplers and has a legal deadline fallback',async()=>{
  const game=new Game();
  const r=await search(game,[],{mode:'v10',seed:345,simulations:600});
  assert.ok(r.local?.rounds>=4);
  assert.ok(game.legalDecisions().includes(r.move));
  const fast=await search(game,[],{mode:'v10',deadline:0});
  assert.ok(game.legalDecisions().includes(fast.move));
});
test('external reranking rejects illegal moves and preserves proven wins',()=>{
  const g=new Game();
  assert.throws(()=>choose(g,{move:'e0e9'}));
  assert.equal(choose(g,{move:'b2b9',score:{kill:3}},[{move:'b2b9',ev:0.5},{move:'a3a4',ev:0.51}]),'b2b9');
});
test('v10 web move and undo keep the original projected game',async()=>{
  const a=await action({action:'new',human:1,mode:'v10',ms:150});
  await action({action:'move',id:a.id,ply:0,move:'b2b9'});
  const b=await action({action:'think',id:a.id,ply:1});
  assert.equal(b.history.length,2);
  assert.ok(!('layout' in b || 'pools' in b));
  const c=await action({action:'undo',id:a.id,ply:2});
  assert.deepEqual(c.board,a.board);
});
