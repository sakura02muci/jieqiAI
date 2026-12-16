import { readFileSync, readdirSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { validateRecord, verifyOpenedShuffle, redactRecord, seededLayout, Position } from '../vendor/jieqi/standard/reference/src/index.js';
let total=0;
for(const folder of readdirSync('output')) {
  const path='output/'+folder+'/';
  if (!existsSync(path+'games.jgrl')) continue;
  const read=f=>readFileSync(path+f,'utf8').trim();
  const summary=JSON.parse(read('summary.json'));
  const match=JSON.parse(read('match.json'));
  const games=read('games.jgrl').split('\n').map(line=>JSON.parse(line));
  const pairs=new Map();
  let points=0;
  for(const g of games) {
    const {layout,salt,seed}=g.shuffle;
    assert.equal(layout,seededLayout(Position.start(),seed));
    assert.ok(validateRecord(g).ok);
    assert.ok(verifyOpenedShuffle(redactRecord(g,'public'),layout,salt).ok);
    const result=match.results.find(r=>r.index===Number(g.tags.round)-1);
    assert.equal(g.result.outcome,result.outcome);
    assert.equal(g.result.reason,result.reason);
    assert.equal(g.moves.length,result.plies);
    const p=pairs.get(seed)??[];
    p.push(g.tags.red);
    pairs.set(seed,p);
    points+=g.result.outcome==='draw'?.5:g.tags[g.result.outcome.split('-')[0]]===summary.engines[0]?1:0;
  }
  assert.equal(games.length,summary.games);
  assert.equal(points/games.length,summary.score);
  assert.equal(pairs.size*2,games.length);
  for (const p of pairs.values()) assert.deepEqual(p.sort(),[...summary.engines].sort());
  console.log(folder,games.length,'verified');
  total+=games.length;
}
assert.ok(total>0);
console.log('Total',total);
