import { readFileSync, readdirSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { validateRecord, verifyOpenedShuffle, redactRecord, seededLayout, Position } from '../vendor/jieqi/standard/reference/src/index.js';
const layoutsBySeed=new Map();
let total=0;
for(const folder of readdirSync('output')) {
  const path='output/'+folder+'/';
  if (!existsSync(path+'games.jgrl')) continue;
  const read=f=>readFileSync(path+f,'utf8').trim();
  const summary=JSON.parse(read('summary.json'));
  const match=JSON.parse(read('match.json'));
  const games=read('games.jgrl').split('\n').map(line=>JSON.parse(line));
  const pairs=new Map();
  let wins=0,draws=0;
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
    if(g.result.outcome==='draw') draws++;
    else if(g.tags[g.result.outcome.split('-')[0]]===summary.engines[0]) wins++;
  }
  assert.equal(games.length,summary.games);
  assert.deepEqual([wins,draws,games.length-wins-draws],[summary.wins,summary.draws,summary.losses]);
  assert.equal((wins+draws/2)/games.length,summary.score);
  assert.equal(match.config.seed,summary.seed);
  const key=JSON.stringify([summary.seed,summary.games]);
  const seeds=[...pairs.keys()].sort();
  if(layoutsBySeed.has(key)) assert.deepEqual(seeds,layoutsBySeed.get(key));
  else layoutsBySeed.set(key,seeds);
  for(const stats of summary.usage??[]) {
    if(!stats) continue;
    const rows=read('usage-'+stats.name+'.jsonl').split('\n').map(line=>JSON.parse(line));
    assert.equal(rows.length,stats.reports);
    assert.equal(stats.maxRSSKiB,Math.max(...rows.map(r=>r.rssKiB)));
    for(const k of ['decisions','rounds','localMoves','alphaBeta','immediate','prior','changed']) {
      if(k in stats) assert.equal(stats[k],rows.reduce((n,r)=>n+r[k],0));
    }
  }
  assert.equal(pairs.size*2,games.length);
  for (const p of pairs.values()) assert.deepEqual(p.sort(),[...summary.engines].sort());
  console.log(folder,games.length,'verified');
  total+=games.length;
}
assert.ok(total>0);
console.log('Total',total);
