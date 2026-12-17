// Run two independent batches. The worker accepts only a string array of
// player-visible codes. Join recorded replies and labels after inference.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {Game,Position,sideName,validateRecord} from '../vendor/jieqi/standard/reference/src/index.js';
import {viewOf} from '../src/jep-ismcts.mjs';

const source=process.argv[2]??'output/fish14-response';
const dir=process.argv[3]??'output/fish14-study';
const budget=process.argv[4]==='budget';
mkdirSync(dir,{recursive:true});
assert.ok(!existsSync(dir+'/rows.jsonl'),'choose a new output directory');
const games=readFileSync(source+'/games.jgrl','utf8').trim().split('\n').map(JSON.parse).sort((a,b)=>a.tags.round-b.tags.round);
const match=JSON.parse(readFileSync(source+'/match.json'));
assert.equal(games.length,match.config.games);
assert.equal(match.state,'finished');
if(budget){
  const prior=new Set(readFileSync('output/fish14-response/games.jgrl','utf8').trim().split('\n').map(line=>JSON.parse(line).shuffle.layout));
  assert.ok(games.every(g=>!prior.has(g.shuffle.layout)));
}
const positions=[], seen=new Set();
for(const g of games){
  assert.ok(validateRecord(g).ok);
  const rec=match.results.find(r=>r.index===Number(g.tags.round)-1);
  assert.ok(rec.verified && rec.errors.length===0);
  for(let ply=1;ply<g.moves.length;ply++){
    if(!g.moves[ply-1].includes(':')) continue;
    const full=Game.fromMoves(Position.start(),g.moves.slice(0,ply));
    const codes=side=>{
      const v=viewOf(full,side);
      assert.ok(!v.start.layout && !v.position.layout);
      return v.history.map(m=>v.codeFor(m,sideName(side)));
    };
    const predict=codes(-full.turn),review=codes(full.turn);
    assert.ok(predict.at(-1).match(/:[A-Z]$/) && review.at(-1).endsWith(':?'));
    const key=JSON.stringify([predict,review]);
    const label={round:+g.tags.round,pair:rec.pair,ply,view:sideName(full.turn),
      unknown:predict.filter(s=>s.endsWith(':?')).length,duplicate:seen.has(key),
      legal:full.legalDecisions().length,actual:g.moves[ply].slice(0,4)};
    seen.add(key);
    positions.push({predict,review,label,legal:full.legalDecisions()});
  }
}
async function batch(task,inputs){
  const command=resolve('external/fish-belief'+(process.platform==='win32'?'.exe':''));
  const child=spawn(command,[task],{env:{...process.env,JIEQI_NET:resolve('external/jieqifish.jnn')},windowsHide:true});
  const stdout=[],stderr=[];
  child.stdout.on('data',x=>stdout.push(x));
  child.stderr.on('data',x=>stderr.push(x));
  const done=new Promise((res,rej)=>{
    child.on('error',rej);
    child.on('close',code=>code===0?res():rej(Error(Buffer.concat(stderr).toString()||'worker exited '+code)));
  });
  child.stdin.end(inputs.map(x=>JSON.stringify(x)).join('\n')+'\n');
  await done;
  const out=Buffer.concat(stdout).toString().trim().split('\n').map(JSON.parse);
  assert.equal(out.length,inputs.length);
  return out;
}
assert.ok(positions.length);
const jobs=4;
const chunks=await Promise.all(Array.from({length:jobs},async(_,i)=>{
  const chunk=positions.filter((_,j)=>j%jobs===i);
  if(!chunk.length)return [];
  const pred=budget?await batch('adaptive',chunk.map(x=>x.review)):await batch('predict',chunk.map(x=>x.predict));
  const controls=budget?await batch('controls',chunk.map(x=>x.review)):null;
  const rev=await batch('review',chunk.map(x=>x.review));
  return chunk.map(({label,legal},i)=>{
    const {fixed,deep}=rev[i];
    assert.equal(fixed.mv,fixed.steps.at(-1).mv);
    assert.ok(legal.includes(fixed.mv)&&legal.includes(deep.mv)&&legal.includes(label.actual));
    if(budget){
      const adaptive=pred[i];
      assert.ok(legal.includes(adaptive.mv));
      const k=adaptive.steps.findIndex(s=>s.nodes>=3000);
      assert.equal(adaptive.stop,k<0?null:k>0&&adaptive.steps[k].mv===adaptive.steps[k-1].mv);
      // Terminal leaves can increment the node counter without a stop poll.
      if(adaptive.stop){
        assert.ok(adaptive.nodes>=adaptive.steps[k].nodes);
        assert.equal(adaptive.mv,adaptive.steps[k].mv);
      }
      const {short,long}=controls[i];
      const taken=adaptive.stop?short:long;
      assert.equal(adaptive.mv,taken.mv);
      assert.equal(adaptive.nodes,taken.nodes);
      return {...label,fixed,deep,adaptive,short,long};
    }
    const {capturer,samples}=pred[i];
    for(const a of [capturer,samples[0]]){
      assert.equal(a.d1.d,1);
      assert.equal(a.d3.d,3);
      for(const m of [a.static,a.d1.mv,a.d3.mv])assert.ok(legal.includes(m));
    }
    for(const a of [capturer,...samples])assert.ok(legal.includes(a.fixed.mv));
    if(!label.unknown)assert.ok(samples.every(s=>s.fixed.mv===fixed.mv));
    return {...label,capturer,samples,fixed,deep};
  });
}));
const data=chunks.flat().sort((a,b)=>a.round-b.round||a.ply-b.ply);
if(budget){
  const total=key=>data.reduce((s,r)=>s+r[key].nodes,0);
  const target=total('adaptive');
  let limit=Math.ceil(target/data.length);
  for(const key of ['uniform','adjusted']){
    const results=await batch('uniform-'+limit,positions.map(x=>x.review));
    for(const [i,r] of data.entries()){
      assert.equal(r.round,positions[i].label.round);
      assert.equal(r.ply,positions[i].label.ply);
      assert.ok(positions[i].legal.includes(results[i].mv));
      r[key]={...results[i],limit};
    }
    if(Math.abs(total(key)/target-1)<=0.01)break;
    limit=Math.ceil(limit*target/total(key));
  }
}
writeFileSync(dir+'/rows.jsonl',data.map(v=>JSON.stringify(v)).join('\n')+'\n');
console.log({positions:data.length,layouts:new Set(data.map(r=>r.pair)).size});
