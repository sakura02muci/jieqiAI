import test from 'node:test';
import assert from 'node:assert/strict';
import {Game,Position,randomLayout} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf,search} from './jep-ismcts.mjs';

test('v9 samples complete layouts but repeats only the player-visible recommendation',async()=>{
  const first=Position.start();first.setLayout(randomLayout(first));
  const second=Position.start();second.setLayout(randomLayout(second));
  const a=new Game(first),b=new Game(second);
  assert.deepEqual(viewOf(a,1).position.board,viewOf(b,1).position.board);
  const run=g=>search(viewOf(g,1),[],{mode:'v9',seed:817,simulations:30,maxPlies:6});
  const x=await run(a),y=await run(b);
  assert.equal(x.move,y.move);
  assert.ok(a.position.layout && b.position.layout);
  assert.ok(x.root.length>1 && x.informationSets>1);
});

test('v9 returns legal deterministic actions at a bounded node budget',async()=>{
  const game=new Game();
  const view=viewOf(game,1),moves=view.legalDecisions();
  const a=await search(view,[],{mode:'v9',seed:46,simulations:48,maxPlies:6});
  const b=await search(view,[],{mode:'v9',seed:46,simulations:48,maxPlies:6});
  assert.ok(moves.includes(a.move));
  assert.equal(a.move,b.move);
  assert.equal(a.simulations,48);
  assert.ok(a.depth>=1 && a.root.length===moves.length);
});
