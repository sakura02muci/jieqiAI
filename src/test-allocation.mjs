import test from 'node:test';
import assert from 'node:assert/strict';
import {Game,Position,seededLayout} from '../vendor/jieqi/standard/reference/src/index.js';
import {search,viewOf} from './jep-ismcts.mjs';
import {revealPriority,drawReveal} from './focus.mjs';

test('allocation only changes revisit priority, and decays with visits',()=>{
  const item={p:.4,child:{value:.75,n:2}};
  assert.equal(revealPriority(item,'v8delta'),.2);
  item.delta=.25;
  assert.ok(Math.abs(revealPriority(item,'v8delta')-.3)<1e-10);
  assert.equal(revealPriority(item,'v8flat'),.2);
  assert.equal(revealPriority(item,'v8'),.2*(1.25-.75**2));
  item.child.n*=2;
  assert.ok(Math.abs(revealPriority(item,'v8delta')-.15)<1e-10);
});

test('budget counts the root and discards partial reveal sets',async()=>{
  const g=new Game();
  const jps=g.position.toJPS();
  const results=[];
  for(const mode of ['v8','v8flat','v8delta']){
    for(const evalCap of [1,2,6,7,8,256]){
      const r=await search(g,[],{mode,evalCap});
      assert.equal(r.evaluations,evalCap);
      assert.equal(g.position.toJPS(),jps);
      assert.ok(g.legalDecisions().includes(r.move));
      if(evalCap<7)assert.deepEqual(r.root,[]);
      if(evalCap===7){
        assert.equal(r.chances,1);
        assert.equal(r.root.length,1);
        results.push(r.root);
      }
      if(evalCap===256)assert.ok(r.revisits>0);
    }
  }
  assert.deepEqual(results[0],results[1]);
  assert.deepEqual(results[0],results[2]);
  await assert.rejects(search(g,[],{mode:'v8',evalCap:0}),/budget/);
});

test('changing an undisclosed capture cannot change allocation or the chosen move',async()=>{
  const run=id=>{
    const g=viewOf(Game.fromMoves(Position.start(),['b2b9=H:'+id]),-1);
    return search(g,['b2b9=H:?'],{mode:'v8delta',evalCap:256});
  };
  assert.deepEqual(await run('R'),await run('S'));
  const start=Position.start();
  start.setLayout(seededLayout(start,'no-layout'));
  await assert.rejects(search(new Game(start),[],{mode:'v8delta'}),/invalid view/);
});

test('uniform ablation keeps first tie choice and changes only the probability input',async()=>{
  const g=new Game();
  const run=(mode,evalCap)=>search(g,[],{mode,evalCap});
  const a=await run('v8',7),b=await run('v8uniform',7);
  assert.equal(a.move,b.move);
  assert.equal(a.score,b.score);
  assert.notEqual(a.root[0].prior,b.root[0].prior);
  const full=await run('v8uniform',256);
  assert.ok(full.root.length>1);
  for(const row of full.root) assert.equal(row.prior,1/g.legalMoves().length);
});

test('one draw per chance visit, with repeatable draws under a fixed seed',async()=>{
  const list=[{p:.25},{p:.5},{p:.25}];
  assert.deepEqual([0,.249,.25,.74,.75,.999].map(u=>list.indexOf(drawReveal(list,u))),[0,0,1,1,2,2]);
  const g=new Game();
  const run=evalCap=>search(g,[],{mode:'v8sample',seed:1234,evalCap});
  const first=await run(2);
  assert.equal(first.chances,1);
  assert.equal(first.root.length,1);
  const r=await run(256);
  assert.deepEqual(r,await run(256));
  assert.equal(r.evaluations,256);
  assert.ok(r.revisits>0);
  for(const row of r.root) assert.ok(Math.abs(row.value)<=1.0000001);
});

test('tree priors affect visits, root priors only affect final scores',async()=>{
  const g=new Game();
  const run=mode=>search(g,[],{mode,evalCap:256});
  const [full,uniform,noExp,noFinal]=await Promise.all(
    ['v8','v8uniform','v8noexp','v8nofinal'].map(run));
  const tree=r=>r.root.map(({move,visits,value,searchPrior})=>({move,visits,value,searchPrior}))
    .sort((a,b)=>a.move.localeCompare(b.move));
  for(const report of [full,uniform,noExp,noFinal])assert.equal(report.evaluations,256);
  assert.deepEqual(tree(full),tree(noFinal));
  assert.deepEqual(tree(uniform),tree(noExp));
  assert.notDeepEqual(tree(full),tree(noExp));
  const flat=1/g.legalMoves().length;
  for(const row of noExp.root)assert.equal(row.searchPrior,flat);
  for(const row of noFinal.root)assert.equal(row.prior,flat);
  for(const r of full.root)assert.equal(r.searchPrior,r.prior);
  const visible=new Map(noExp.root.map(r=>[r.move,r.prior]));
  for(const r of full.root)if(visible.has(r.move))assert.equal(r.prior,visible.get(r.move));
  assert.ok(full.root.some(r=>r.merit!==noFinal.root.find(x=>x.move===r.move).merit));
});
