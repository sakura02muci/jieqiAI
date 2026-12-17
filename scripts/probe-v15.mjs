// Match controls by player and nearest ply within the same game.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {Game,Position,sideName,validateRecord} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';
import {run} from './v15-batch.mjs';

const [source,dir]=process.argv.slice(2);
mkdirSync(dir,{recursive:true});
assert.ok(!existsSync(dir+'/rows.jsonl'),'use a new directory');
const readGames=path=>readFileSync(path+'/games.jgrl','utf8').trim().split(/\r?\n/).map(JSON.parse);
const games=readGames(source).sort((a,b)=>+a.tags.round-+b.tags.round);
const match=JSON.parse(readFileSync(source+'/match.json'));
assert.equal(match.state,'finished');
assert.equal(match.config.games,games.length);
assert.equal(match.results.length,games.length);
const seed=match.config.seed;
assert.ok(['fish15-develop','fish15-test','fish15-replica'].includes(seed));
const prior=['fish14-response','fish14-budget','fish14-clock'];
if(seed!=='fish15-develop')prior.push('fish15-develop');
if(seed==='fish15-replica')prior.push('fish15-test');
const existing=new Set(prior.flatMap(x=>readGames('output/'+x).map(g=>g.shuffle.layout)));
assert.ok(games.every(g=>!existing.has(g.shuffle.layout)));
const positions=[],seen=new Set(),pairs=new Map();
for(const g of games){
  assert.ok(validateRecord(g).ok);
  const round=+g.tags.round;
  const result=match.results.find(r=>r.index===round-1);
  assert.ok(result.verified && !result.errors.length);
  const pair=result.pair;
  if(pairs.has(pair))assert.equal(pairs.get(pair),g.shuffle.layout);
  pairs.set(pair,g.shuffle.layout);
  const full=Game.fromMoves(Position.start(),g.moves);
  const dark=[],ordinary=[];
  for(let ply=8;ply<g.moves.length;ply++)
    (g.moves[ply-1].includes(':')?dark:ordinary).push(ply);
  for(let j=0;j<2 && dark.length;j++){
    const state=(Math.imul(round,2654435761)^Math.imul(pair+1,2246822519)^Math.imul(j,3266489917))>>>0;
    const [target]=dark.splice(state%dark.length,1);
    const near=ordinary.filter(x=>x%2===target%2).sort((a,b)=>Math.abs(a-target)-Math.abs(b-target))[0];
    if(near)ordinary.splice(ordinary.indexOf(near),1);
    for(const ply of [target,near].filter(Boolean)){
      const kind=ply===target?'dark':full.history[ply-1].capture?'other':'quiet';
      const game=Game.fromMoves(Position.start(),g.moves.slice(0,ply));
      const view=viewOf(game,game.turn),p=view.position;
      assert.ok(!view.start.layout&&!p.layout);
      const codes=view.history.map(m=>view.codeFor(m,sideName(game.turn)));
      const key=JSON.stringify(codes);
      const legal=view.legalDecisions();
      const label={round,pair,ply,target,kind,actual:g.moves[ply].slice(0,4),duplicate:seen.has(key),legal:legal.length};
      seen.add(key);
      positions.push({codes,label,legal,counts:[p.poolSize(game.turn),p.darkCount(game.turn),
        p.poolSize(-game.turn),p.darkCount(-game.turn)]});
    }
  }
}
assert.equal(pairs.size,games.length/2);
assert.equal(new Set(pairs.values()).size,pairs.size);
console.log({seed,priorLayouts:existing.size,positions:positions.length});
const values=await run('trajectory',positions.map(x=>x.codes));
const rows=positions.map(({codes,label,counts,legal},i)=>{
  const v=values[i];
  assert.equal(v.unknownLosses,codes.filter(s=>s.endsWith(':?')).length);
  assert.deepEqual([v.poolSize,v.darkCount,v.oppPoolSize,v.oppDarkCount],counts);
  assert.equal(v.darkCapture,label.kind==='dark');
  assert.equal(v.capture,label.kind!=='quiet');
  assert.ok(legal.includes(label.actual));
  for(const a of [v.reference,v.trajectory,v.short,v.fixed,...v.trajectory.steps])
    assert.ok(legal.includes(a.mv),a.mv);
  const steps=v.trajectory.steps;
  assert.equal(steps.at(-1).mv,v.trajectory.mv);
  const gate=steps.find(a=>a.nodes>=3000)??steps.at(-1);
  assert.ok(v.short.nodes>=gate.nodes);
  if(v.short.mv!==gate.mv || v.short.d!==gate.d){
    v.short.returned={mv:v.short.mv,d:v.short.d};
    Object.assign(v.short,{mv:gate.mv,d:gate.d,completedNodes:gate.nodes,kill:null});
  }
  return {...label,codes,...v};
});
const counts=Object.fromEntries(['dark','other','quiet'].map(k=>[k,rows.filter(r=>r.kind===k).length]));
const meta={source,games:games.length,seed,pairs:pairs.size,priorLayouts:existing.size,counts,
  timeout:match.results.filter(r=>r.reason==='time').map(r=>r.pair)};
console.log(meta);
writeFileSync(dir+'/rows.jsonl',rows.map(JSON.stringify).join('\n')+'\n');
writeFileSync(dir+'/meta.json',JSON.stringify(meta,null,2)+'\n');
