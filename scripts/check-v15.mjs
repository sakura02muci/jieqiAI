import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {Game,Position,sideName} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';

const allLayouts=new Set();
for(const source of ['fish14-response','fish14-budget','fish14-clock','fish15-develop','fish15-test','fish15-replica']){
  const games=readFileSync('output/'+source+'/games.jgrl','utf8').trim().split(/\r?\n/).map(JSON.parse);
  const layouts=new Set(games.map(g=>g.shuffle.layout));
  assert.equal(layouts.size,games.length/2);
  for(const layout of layouts){
    assert.ok(!allLayouts.has(layout),'cross-split layout');
    allLayouts.add(layout);
  }
}
let n=0;
for(const [source,dir] of [['develop','devdata'],['test','validation'],['replica','replication']]){
  const games=new Map(readFileSync('output/fish15-'+source+'/games.jgrl','utf8').trim()
    .split(/\r?\n/).map(JSON.parse).map(g=>[+g.tags.round,g]));
  const rows=readFileSync('output/fish15-'+dir+'/rows.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
  const meta=JSON.parse(readFileSync('output/fish15-'+dir+'/meta.json'));
  const seen=new Set();
  for(const r of rows){
    const g=games.get(r.round);
    const full=Game.fromMoves(Position.start(),g.moves.slice(0,r.ply));
    const view=viewOf(full,full.turn),p=view.position;
    assert.deepEqual(r.codes,view.history.map(e=>view.codeFor(e,sideName(view.turn))));
    assert.equal(r.actual,g.moves[r.ply].slice(0,4));
    assert.equal(r.kind==='dark',g.moves[r.ply-1].includes(':'));
    assert.equal(r.unknownLosses,r.codes.filter(s=>s.endsWith(':?')).length);
    assert.deepEqual([r.poolSize,r.darkCount,r.oppPoolSize,r.oppDarkCount],
      [p.poolSize(view.turn),p.darkCount(view.turn),p.poolSize(-view.turn),p.darkCount(-view.turn)]);
    const key=JSON.stringify(r.codes);
    assert.equal(r.duplicate,seen.has(key)); seen.add(key);
    const legal=view.legalDecisions();
    for(const a of [r.short,r.trajectory,r.fixed,r.reference,...r.trajectory.steps]){
      assert.ok(legal.includes(a.mv));
      if(a.completedNodes!=null)assert.ok(a.completedNodes<=a.nodes);
    }
    const gate=r.trajectory.steps.find(s=>s.nodes>=3000)??r.trajectory.steps.at(-1);
    assert.equal(r.short.mv,gate.mv);
    assert.ok(r.short.nodes>=gate.nodes);
  }
  assert.equal(rows.length,Object.values(meta.counts).reduce((a,b)=>a+b));
  console.log(source,rows.length,'projected positions verified');
  n+=rows.length;
}
for(const file of ['README.md','output/v15研究报告.md','docs/plans/2026-12-17-v15.md','docs/plans/2026-12-17-v15b.md']){
  const body=readFileSync(file,'utf8');
  for(const [,href] of body.matchAll(/\]\(([^)]+)\)/g)){
    if(/^(https?:|#)/.test(href))continue;
    assert.ok(existsSync(resolve(dirname(file),href)),file+' -> '+href);
  }
}
console.log({layouts:allLayouts.size,positions:n});
