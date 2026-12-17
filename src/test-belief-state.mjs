import test from 'node:test';
import assert from 'node:assert/strict';
import {Game,Position,RED,BLACK,sideName,seededLayout} from '../vendor/jieqi/standard/reference/src/index.js';
import {prior} from './focus.mjs';
import {viewOf,determinize,search} from './jep-ismcts.mjs';
import {sampleForActor as resample,marginal,responseViews} from './belief-state.mjs';

const sampleForActor=(w,a,s)=>resample(w,a,s,{viewOf,determinize});
const poolState=(g,s)=>Array.from(g.position.pool(s).slice(2,8));

function world(moves,layout=''){
 const start=Position.start();
 if(layout)start.setLayout(seededLayout(start,layout));
 return Game.fromMoves(start,moves);
}

test('actor sampling receives exactly that actor projected history',()=>{
 const g=world(['a3a4=S','a6a5=S','b2b9=R:?'],'77');
 for(const side of [RED,BLACK]){
  const a=sampleForActor(g,side,17),b=sampleForActor(g,side,17);
  assert.equal(a.projection.position.layout,null);
  assert.equal(a.sampled.position.layout.length,90);
  assert.deepEqual(a.observed,b.observed);
  assert.equal(a.sampled.position.toJPS({layout:true}),b.sampled.position.toJPS({layout:true}));
  const sampledPool=poolState(a.sampled,side),viewPool=poolState(a.projection,side);
  assert.ok(sampledPool.every((count,i)=>count<=viewPool[i]));
  assert.equal(a.sampled.position.poolSize(side),a.sampled.position.darkCount(side));
  assert.deepEqual(a.observed,a.projection.history.map(e=>a.projection.codeFor(e,sideName(side))));
 }
});

test('changing a private disclosure cannot change the other actors sample',()=>{
 const g=world(['a3a4=S','a6a5=S','b2b9=R:?'],'77');
 let changed;
 for(let i=0;i<1000&&!changed;i++)try{
  const candidate=world(['a3a4=S','a6a5=S','b2b9=R:?'],String(i));
  if(candidate.history.at(-1).captured!==g.history.at(-1).captured)changed=candidate;
 }catch{}
 assert.ok(changed);
 const a=sampleForActor(g,BLACK,91),b=sampleForActor(changed,BLACK,91);
 assert.deepEqual(a.observed,b.observed);
 assert.equal(a.sampled.position.toJPS({layout:true}),b.sampled.position.toJPS({layout:true}));
});

test('sampler rejects arbiter layouts hidden from the search caller',()=>{
 const g=world(['a3a4=S','a6a5=S','b2b9=R:?'],'77');
 const projected=Game.fromMoves(Position.start(),g.history.map(e=>g.codeFor(e,sideName(BLACK))));
 assert.equal(projected.position.layout,null);
 assert.throws(()=>sampleForActor(projected,RED,1),/search world/);
});

test('unobserved capture and subsequent reveal share one finite pool',()=>{
 const before=Game.fromMoves(Position.start(),['b2b9=R:?']);
 const after=Game.fromMoves(Position.start(),['b2b9=R:?','h7h0=C:S']);
 assert.deepEqual(marginal(before,BLACK),[2,2,2,2,2,5].map(n=>n/15));
 assert.deepEqual(marginal(after,BLACK),[2,2,2,2,1,5].map(n=>n/14));
 for(let i=1;i<=64;i++){
  const w=determinize(after,['b2b9=R:?','h7h0=C:S'],i);
  assert.equal(w.history[1].captured,7);
  for(const side of [RED,BLACK])assert.equal(w.position.darkCount(side),w.position.poolSize(side));
 }
});

test('v16b probes an opponent without overwriting root knowledge',async()=>{
 const full=world(['a3a4=S','a6a5=S','b2b9=R:?'],'77');
 const a=sampleForActor(full,BLACK,131);
 const key=a.projection.position.key();
 const run=()=>search(a.projection,a.observed,{mode:'v16b',simulations:64,seed:46,maxPlies:6});
 const x=await run();
 assert.ok(x.probes>0 && full.legalDecisions().includes(x.move));
 assert.deepEqual(x,await run());
 assert.equal(a.projection.position.key(),key);
});

test('one loss gives exact weighted responder views without disclosing the last capture',()=>{
 const histories=['S','C'].map(t=>world(['b2b9=R:?','h7h0=C:'+t]));
 const views=responseViews(histories[0],viewOf);
 assert.deepEqual(views,responseViews(histories[1],viewOf));
 assert.deepEqual(views.map(v=>v.p),[2,2,2,2,1,5].map(n=>n/14));
 assert.deepEqual(views.map(v=>v.identity),[...'AEHRCS']);
 for(const v of views)assert.deepEqual(v.observed,['b2b9=R:'+v.identity,'h7h0=C:?']);
 assert.throws(()=>responseViews(world(['b2b9=R:?']),viewOf),/capturer/);
});

test('sham and resampled variants use the same root draws and different backups',async()=>{
 const g=world(['b2b9=R:?']);
 const run=mode=>search(g,['b2b9=R:?'],{mode,simulations:160,seed:56,maxPlies:6});
 const a=await run('v16s'),b=await run('v16b');
 assert.equal(a.algorithm,'sham-puct');
 assert.equal(b.algorithm,'belief-puct');
 assert.equal(a.simulations,b.simulations);
 assert.ok(a.probes && b.probes);
 assert.notDeepEqual(a.root,b.root);
});

test('residual policy is opt-in and preserves all legal moves',async()=>{
 const g=world([]),legal=g.legalMoves();
 const before=prior(g.position,legal),after=prior(g.position,legal,true);
 assert.deepEqual(new Set(before.map(r=>r.m)),new Set(after.map(r=>r.m)));
 assert.ok(Math.abs(after.reduce((s,r)=>s+r.p,0)-1)<1e-10);
 assert.notDeepEqual(before,after);
 assert.deepEqual(before,prior(g.position,legal));
 const plan=await search(g,[],{mode:'v16p',simulations:128,seed:1});
 assert.ok(g.legalDecisions().includes(plan.move));
});
