// Optional external mode. Re-rank near ties by downside risk and the
// independent student policy. Never send the referee layout to a subprocess.
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {EngineProcess} from '../vendor/jieqi/shared/server/engine-process.js';
import {sideName,decisionCode} from '../vendor/jieqi/standard/reference/src/index.js';
import {prior} from './focus.mjs';
const command=fileURLToPath(new URL('../external/jieqifish'+(process.platform==='win32'?'.exe':''),import.meta.url));
const net=fileURLToPath(new URL('../external/jieqifish.jnn',import.meta.url));
export function installed() {
  return existsSync(command) && existsSync(net) &&
    createHash('sha256').update(readFileSync(net)).digest('hex')==='afe73992685888515c6b7c1f66d03225ddb8ae417b0c6cdc201cb132d0f2f722';
}
export function choose(game,reply,candidates=[]) {
  const moves=game.legalMoves();
  const priors=new Map(prior(game.position,moves).map(r=>[decisionCode(r.m),r.p]));
  if(!priors.has(reply.move)) throw Error('Jieqifish returned illegal move');
  const base=candidates.find(c=>c.move===reply.move);
  if(!base || reply.score?.kill || base.ev<0.08 || base.ev>0.92) return reply.move;
  let best=-Infinity,pick=reply.move;
  for(const c of candidates) {
    if(!priors.has(c.move)||!Number.isFinite(c.ev)||Math.abs(c.ev-base.ev)>0.012) continue;
    const risk=(c.reveals??[]).reduce((sum,r)=>sum+r.p*Math.max(0,c.ev-r.ev),0);
    const score=c.ev-0.075*risk+0.002*Math.log(0.02+priors.get(c.move));
    if(score>best) { best=score;pick=c.move; }
  }
  return pick;
}
export class Expert {
  async open() {
    if(!installed()) throw Error('需要 Jieqifish 和 gen 172 权重');
    const e=this.engine=new EngineProcess({command,env:{...process.env,JIEQI_NET:net}});
    e.send({type:'hello'});
    const hello=await e.expect(m=>m.type==='hello');
    if(!hello.engine.x_net?.startsWith('91958c17')) throw Error('权重加载失败');
    for(const [name,value] of Object.entries({threads:1,hash_mb:32,move_overhead_ms:2})) e.send({type:'option',name,value});
    e.send({type:'newgame',rules:'jieqi'});
  }
  async think(game,ms,limits={},raw=false) {
    if(game.position.layout || game.start.layout) throw Error('player view required');
    const e=this.engine,view=sideName(game.turn);
    const moves=game.history.map(entry=>game.codeFor(entry,view));
    e.send({type:'position',start:game.start.toJPS(),moves,view,rules:game.rules.id});
    e.send({type:'go',limits:{...limits,time_ms:ms,candidates:4},candidates:4});
    const reply=await e.expect(m=>['move','resign','error'].includes(m.type),ms+3000);
    if(reply.type!=='move') throw Error(reply.message||'Jieqifish stopped');
    const info=e.drain('info').at(-1);
    const move=raw?reply.move:choose(game,reply,info?.candidates);
    if(!game.legalDecisions().includes(move)) throw Error('引擎返回的走法不合法');
    const ev=info?.candidates?.find(c=>c.move===move)?.ev??reply.score?.ev??0.5;
    return {move,algorithm:raw?'fish':'expert',changed:move!==reply.move,depth:info?.depth??0,simulations:info?.nodes??0,score:2*ev-1};
  }
  close() {return this.engine?.quit(300);}
}
