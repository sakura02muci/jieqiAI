import test from 'node:test';
import assert from 'node:assert/strict';
import {Game,Position,seededLayout} from '../vendor/jieqi/standard/reference/src/index.js';
import {replyExposure,revealPriority} from './focus.mjs';
import {search,viewOf} from './jep-ismcts.mjs';
import {action} from './server.mjs';

const branch=(p,value,n=1,final=false)=>({p,child:{value,n,final}});
test('v18 discounts only live unverified probability mass',()=>{
  const rows=[branch(.25,.6),branch(.5,0,2),branch(.25,0,1,true)];
  assert.ok(Math.abs(replyExposure(rows)-.16)<1e-12);
  rows[0].child.n++;
  assert.equal(replyExposure(rows),0);
  assert.equal(replyExposure([branch(1,-1,1,true)]),0);
});

test('v18 checks promising reveals first, then restores the v8 priority',()=>{
  const good=branch(.3,-.7),bad=branch(.3,.7);
  assert.equal(revealPriority(good,'v8'),revealPriority(bad,'v8'));
  assert.ok(revealPriority(good,'v18')>revealPriority(bad,'v18'));
  good.child.n=2;
  assert.equal(revealPriority(good,'v18'),revealPriority(good,'v8'));
  assert.equal(revealPriority(good,'v8flat'),.15);
});

test('v18 preserves observations and cannot access an undisclosed capture',async()=>{
  const run=async id=>{
    const g=viewOf(Game.fromMoves(Position.start(),['b2b9=H:'+id]),-1);
    const jps=g.position.toJPS();
    const result=await search(g,['b2b9=H:?'],{mode:'v18',simulations:180});
    assert.equal(result.algorithm,'reply-check');
    assert.ok(g.legalDecisions().includes(result.move));
    assert.equal(g.position.toJPS(),jps);
    assert.ok(result.chances>0);
    for(const row of result.root){
      assert.ok(row.exposure>=0 && row.exposure<1.0000001);
      assert.equal(row.value,Math.max(-1,row.mean-.12*row.exposure));
    }
    return result;
  };
  assert.deepEqual(await run('R'),await run('S'));
  const start=Position.start();
  start.setLayout(seededLayout(start,'test18'));
  await assert.rejects(search(new Game(start),[],{mode:'v18'}),/invalid view/);
  const g=new Game();
  assert.ok(g.legalDecisions().includes((await search(g,[],{mode:'v18',deadline:0})).move));
});

test('v18 web play, redaction and undo',async()=>{
  const a=await action({action:'new',human:1,mode:'v18',ms:150});
  await action({action:'move',id:a.id,ply:0,move:'b2b9'});
  const b=await action({action:'think',id:a.id,ply:1});
  assert.equal(b.history.length,2);
  assert.ok(['immediate','reply-check'].includes(b.stats.algorithm));
  assert.ok(!('layout' in b || 'pools' in b));
  const c=await action({action:'undo',id:a.id,ply:2});
  assert.deepEqual(c.board,a.board);
});
