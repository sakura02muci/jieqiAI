// Offline replay on player projections. No layout or raw record enters JEP.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {EngineProcess} from '../vendor/jieqi/shared/server/engine-process.js';
import {Game,Position,sideName} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';
const dir=resolve(process.argv[2]??'external/replay-fish11');
mkdirSync(dir);
const trace=resolve(dir,'trace.jsonl');
const source='output/q10-check-v10-jieqifish/games.jgrl';
const games=readFileSync(source,'utf8').trim().split('\n').map(JSON.parse).sort((a,b)=>a.tags.round-b.tags.round);
const nodes=8000;
const engines=['original','off','probe'].map(mode=>new EngineProcess({
  command:resolve('external', (mode==='original'?'jieqifish':'fish-belief')+(process.platform==='win32'?'.exe':'')),
  env:{...process.env,JIEQI_NET:resolve('external/jieqifish.jnn'),BELIEF_MODE:mode,...(mode==='probe'?{BELIEF_TRACE:trace}:{})}
}));
const checks=[];
async function run(e,position,budget=nodes){
  e.send({type:'newgame',rules:'jieqi'});
  e.send(position);
  e.send({type:'go',limits:{nodes:budget}});
  const r=await e.expect(m=>['move','resign','error'].includes(m.type));
  assert.equal(r.type,'move',JSON.stringify(r));
  const info=e.drain('info').at(-1);
  return {move:r.move,score:r.score,depth:info?.depth,nodes:info?.nodes};
}
try {
  for(const e of engines){
    e.send({type:'hello'});
    const h=await e.expect(m=>m.type==='hello');
    assert.ok(h.engine.x_net.startsWith('91958c17'));
    for(const [name,value] of Object.entries({threads:1,hash_mb:32,move_overhead_ms:2})) e.send({type:'option',name,value});
  }
  for(const g of games)for(const ply of [6,11,16,21,26,31,36,41]){
    if(g.moves.length<=ply)continue;
    const full=Game.fromMoves(Position.start(),g.moves.slice(0,ply));
    const v=viewOf(full,full.turn),view=sideName(v.turn);
    assert.ok(!v.start.layout && !v.position.layout);
    const moves=v.history.map(m=>v.codeFor(m,view));
    const position={type:'position',start:v.start.toJPS(),view,moves,rules:'jieqi'};
    const [base,off,probe]=await Promise.all(engines.map(e=>run(e,position)));
    assert.deepEqual(off,base);
    assert.ok([base,probe].every(r=>v.legalDecisions().includes(r.move)));
    const deep=base.move!==probe.move?await run(engines[0],position,10*nodes):null;
    checks.push({deep,round:g.tags.round,ply,view,private:moves.some(m=>/:[A-Z]/.test(m)),hidden:moves.some(m=>m.includes(':?')),base,probe});
  }
} finally {await Promise.all(engines.map(e=>e.quit(500)))}
const rows=readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse);
assert.equal(rows.length,checks.length);
const cases=rows.flatMap((r,i)=>r.cases.map(c=>({...c,i})));
const positive=cases.filter(c=>c.gain>1e-9).sort((a,b)=>b.gain-a.gain);
const disagreements=checks.filter(c=>c.deep);
const summary={source,nodes,disagreements:disagreements.length,deepNodes:10*nodes,
  supportsBase:disagreements.filter(c=>c.deep.move===c.base.move).length,
  supportsProbe:disagreements.filter(c=>c.deep.move===c.probe.move).length,
  close:rows.filter(r=>r.close && r.complete).length,closePositive:rows.filter(r=>r.close&&r.complete&&Math.max(...r.gain)>1e-9).length,
  matched:checks.length,red:checks.filter(c=>c.view==='red').length,
  private:checks.filter(c=>c.private).length,hidden:checks.filter(c=>c.hidden).length,
  eligible:rows.filter(r=>r.eligible).length,attempts:rows.filter(r=>r.attempted).length,
  captures:cases.length,positive:positive.length,changed:rows.filter(r=>r.pick!==r.base).length,
  meanGain:cases.reduce((s,c)=>s+c.gain,0)/cases.length,maxGain:positive[0]?.gain};
if(positive.length) {
  const c=positive[0],b=c.replies[0].branches.toSorted((a,b)=>b.gain-a.gain)[0];
  const {round,ply,view}=checks[c.i];
  summary.example={round,ply,view,capture:c.capture,reveal:c.reveal,reply:c.replies[0].move,public:b.reveal,
    gain:b.gain,decisions:b.rows.map(([p,q],j)=>[b.ids[j],p,b.actions[q.indexOf(Math.max(...q))]])};
}
writeFileSync(resolve(dir,'probe.json'),JSON.stringify({summary,checks},null,2)+'\n');
console.log(summary);
