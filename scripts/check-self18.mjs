// Audit the paired benchmark independently of the summary, using records.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Position,seededLayout,validateRecord} from '../vendor/jieqi/standard/reference/src/index.js';

// One full batch was replaced after a process exit. Keep the exclusion auditable.
const excluded=JSON.parse(readFileSync('output/self18-repeat-v9/match.json','utf8'));
const forfeits=excluded.results.filter(g=>g.reason==='forfeit');
assert.equal(excluded.results.length,60);
assert.equal(forfeits.length,1);
assert.equal(forfeits[0].index,48);
assert.equal(forfeits[0].note,'v9: black exited (3221225477)');
const seen=new Set();
let total=0;
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
for(const [prefix,count,ms] of [['self18-',100,25],['self18-repeat-',60,50]]){
  let reference;
  const groups=['v7','v9','v8','v10'].map(b=>['v18',b,ms===50&&b==='v9'?'self18-rerun-v9':prefix+b]);
  for(const b of ['v7','v9'])groups.push(['v8',b,ms===25?'self18-core-'+b:'self18-core-repeat-'+b]);
  if(ms===25)groups.push(['v8','v8flat','self18-core-v8flat']);
  for(const [engine,opponent,name] of groups){
    const path='output/'+name+'/';
    const read=f=>readFileSync(path+f,'utf8').trim();
    const summary=JSON.parse(read('summary.json'));
    const games=read('games.jgrl').split(/\r?\n/).map(JSON.parse);
    assert.equal(games.length,count);
    total+=games.length;
    assert.equal(summary.seed,ms===25?'self18-main':'self18-repeat');
    assert.equal(summary.graceMs,1500);
    assert.equal(summary.maxMoves,260);
    assert.equal(summary.games,count);
    assert.equal(summary.verified,count);
    assert.equal(summary.timeMs,ms);
    assert.deepEqual(summary.engines,[engine,opponent]);
    assert.deepEqual(summary.errors,[]);
    assert.equal(summary.error,null);
    const pairs=new Map();
    let wins=0,draws=0;
    for(const game of games){
      assert.ok(validateRecord(game).ok);
      const {layout,seed}=game.shuffle;
      assert.equal(layout,seededLayout(Position.start(),seed));
      const {outcome,reason}=game.result;
      assert.ok(!['time','forfeit'].includes(reason));
      const {red,black}=game.tags;
      assert.deepEqual([red,black].sort(),[engine,opponent].sort());
      const i=red===engine?0:1;
      const scores=pairs.get(layout)??[null,null];
      assert.equal(scores[i],null);
      scores[i]=outcome==='draw' ? 0.5 : Number(outcome===(i?'black-win':'red-win'));
      if(scores[i]===1)wins++;
      if(scores[i]===.5)draws++;
      pairs.set(layout,scores);
    }
    const keys=[...pairs.keys()].sort();
    assert.equal(keys.length,count/2);
    if(reference)assert.deepEqual(keys,reference);
    else {
      reference=keys;
      for(const layout of keys){
        assert.ok(!seen.has(layout),'layout reused across time controls');
        seen.add(layout);
      }
    }
    assert.deepEqual([wins,draws,count-wins-draws],[summary.wins,summary.draws,summary.losses]);
    const scores=[...pairs.values()].map(pair=>{
      assert.ok(!pair.includes(null));
      return mean(pair);
    });
    const m=mean(scores);
    const margin=1.96*Math.sqrt(mean(scores.map(x=>(x-m)**2))/(scores.length-1));
    assert.equal(m,summary.score);
    assert.ok(Math.abs(Math.max(0,m-margin)-summary.approx95[0])<1e-10);
    assert.ok(Math.abs(Math.min(1,m+margin)-summary.approx95[1])<1e-10);
    const pct=x=>(x*100).toFixed(2)+'%';
    console.log([engine,opponent,ms,wins+'/'+draws+'/'+summary.losses,pct(m),
      summary.approx95.map(pct).join('–'),summary.timing.map(t=>t.mean.toFixed(2)).join('/')].join(' | '));
  }
}
console.log(total,'verified games on',seen.size,'distinct starting layouts');
