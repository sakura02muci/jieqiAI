import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, Position, decisionCode, DARK } from '../vendor/jieqi/standard/reference/src/index.js';
import { determinize, search, viewOf, informationKey } from './jep-ismcts.mjs';

test('determinization preserves the view while sampling a complete starting deal', () => {
  const start = Position.start();
  const view = Game.fromMoves(start, []);
  const a = determinize(view, [], 17);
  const b = determinize(view, [], 91);
  assert.equal(a.position.layout.length, 90);
  assert.deepEqual([...a.position.board], [...view.position.board]);
  assert.deepEqual([...a.legalMoves()], [...view.legalMoves()]);
  assert.notDeepEqual([...a.position.layout], [...b.position.layout]);
  for (let p = 0; p < 90; p++) {
    if (Math.abs(a.position.board[p]) === DARK) assert.ok(a.position.layout[p] > 0);
  }
});

test('a public reveal stays fixed across sampled worlds', () => {
  const start = Position.start();
  const world = determinize(Game.fromMoves(start, []), [], 42);
  const move = world.legalMoves().find((candidate) => Math.abs(world.position.board[candidate & 127]) === DARK);
  assert.ok(move);
  const entry = world.play(decisionCode(move));
  const viewCode = world.codeFor(entry, 'red');
  const viewer = Game.fromMoves(start, [viewCode]);
  const next = determinize(viewer, [viewCode], 123);
  assert.deepEqual([...next.position.board], [...viewer.position.board]);
  assert.deepEqual([...next.legalMoves()], [...viewer.legalMoves()]);
  assert.equal(next.history[0].reveal, entry.reveal);
});

test('fixed seed gives a legal repeatable information-set policy', async () => {
  const game = Game.fromMoves(Position.start(), []);
  const one = await search(game, [], { simulations: 128, maxPlies: 12, seed: 712 });
  const two = await search(game, [], { simulations: 128, maxPlies: 12, seed: 712 });
  assert.ok(game.legalMoves().some((move) => decisionCode(move) === one.move));
  assert.deepEqual(one, two);
  assert.equal(one.simulations, 128);
  assert.equal(one.root.reduce((sum, item) => sum + item.visits, 0), 128);
});

test('search stops at its deadline with a legal fallback', async () => {
  const game = Game.fromMoves(Position.start(), []);
  const result = await search(game, [], { simulations: 100000, maxPlies: 12, seed: 3, deadline: Date.now() });
  assert.ok(game.legalMoves().some((move) => decisionCode(move) === result.move));
  assert.equal(result.simulations, 0);
});

test('only the capturing player distinguishes two otherwise identical outcomes', () => {
  const a = Game.fromMoves(Position.start(),['b2b9=S:H']);
  const b = Game.fromMoves(Position.start(),['b2b9=S:R']);
  assert.notEqual(informationKey(a,1),informationKey(b,1));
  assert.equal(informationKey(a,-1),informationKey(b,-1));
  const hidden = viewOf(a,-1);
  assert.equal(hidden.history[0].code,'b2b9=S:?');
  const ids=new Set();
  for(let i=1;i<60;i++) {
    const deal=determinize(hidden,['b2b9=S:?'],i);
    ids.add(deal.history[0].captured);
    assert.equal(informationKey(deal,-1),informationKey(hidden,-1));
    assert.equal(deal.position.pools[1].reduce((a,b)=>a+b),14);
  }
  assert.ok(ids.size>1);
});

test('same observation gives the same policy and all local variants run', async () => {
  for (const mode of ['v2','v3','v4','v5d','v5']) {
    const play=async captured=>{
      const game=viewOf(Game.fromMoves(Position.start(),['b2b9=S:'+captured]),-1);
      const result=await search(game,[game.history[0].code],{mode,seed:345,simulations:80});
      assert.ok(game.legalDecisions().includes(result.move));
      if (['v4','v5d','v5'].includes(mode)) {
        assert.equal(result.local.method,({v4:'C',v5d:'D',v5:'E'})[mode]);
        assert.equal(result.local.rounds,12);
        assert.ok(Math.abs(result.local.policy.reduce((s,p)=>s+p,0)-1)<1e-8);
      }
      return result;
    };
    assert.deepEqual(await play('H'),await play('R'));
  }
});

test('a fully revealed board uses the bounded alpha-beta search',async()=>{
  const game=new Game(Position.parse('4g4/9/9/9/4S4/9/9/9/9/4G4 r - - 0 1'));
  const result=await search(game,[],{mode:'v5',simulations:400});
  assert.equal(result.algorithm,'alpha-beta');
  assert.ok(result.depth>0 && game.legalDecisions().includes(result.move));
});

test('search refuses unprojected referee positions',async()=>{
  const game=determinize(new Game(),[],94);
  await assert.rejects(search(game,[]),/view/);
});
