import {readFileSync} from 'node:fs';
import {DARK,moveFrom,decisionCode,legalMoves,hasLegalMove} from '../vendor/jieqi/standard/reference/src/index.js';
import {immediate} from './tactics.mjs';
import {neural} from './neural.mjs';
import {context,describe} from './policy-features.mjs';

const weights=new Float32Array(JSON.parse(readFileSync(new URL('./policy-v8.json',import.meta.url),'utf8')));
if(weights.length!==5101 || !weights.every(Number.isFinite)) throw Error('invalid policy weights');

let residual;
function policyCorrection(ids) {
  if(!residual) {
    const w=Float32Array.from(JSON.parse(readFileSync(new URL('./policy-v16.json',import.meta.url),'utf8')));
    if(w.length!==5102*16||!w.every(Number.isFinite)) throw Error('invalid residual weights');
    residual=w;
  }
  let output=0;
  for(let j=0;j<16;j++){
    let sum=0;
    for(const id of ids) sum+=residual[id*16+j];
    output+=Math.max(0,sum)*residual[5101*16+j];
  }
  return output;
}

export function prior(pos,moves,useResidual=false) {
  const attacked=context(pos);
  const rows=moves.map(m=>{
    let logit=0;
    const ids=describe(pos,m,attacked);
    for(const id of ids) logit+=weights[id];
    if(useResidual) logit+=policyCorrection(ids);
    return {m,logit,n:0,value:0};
  }).sort((a,c)=>c.logit-a.logit);
  let sum=0;
  for(const r of rows) sum+=r.p=Math.exp((r.logit-rows[0].logit)*0.78);
  for(const r of rows) r.p=0.94*r.p/sum+0.06/rows.length;
  return rows;
}
export function outcomes(pos,m) {
  if(Math.abs(pos.board[moveFrom(m)])!==DARK) return [{type:0,p:1}];
  const pool=pos.pools[pos.turn===1?0:1];
  let total=0;
  const list=[];
  for(let type=2;type<=7;type++) if(pool[type]) {
    total+=pool[type];
    list.push({type,p:pool[type]});
  }
  if(!total) throw Error('empty reveal pool');
  for(const item of list) item.p/=total;
  return list;
}

// V18. After an attractive reveal, check a reply before trusting the static
// estimate. A finished branch needs no check. Probability mass is always
// preserved in the expectation, even for branches not yet checked.
export function replyExposure(list) {
  let mass=0;
  for(const {p,child} of list) {
    if(!child.final && child.n===1) mass+=p*(1-child.value*child.value);
  }
  return mass;
}
export function revealPriority(item,mode) {
  const {p,child}=item;
  if(mode==='v8flat') return p/child.n;
  const u=1-child.value**2;
  // child.value is in the responder's perspective. High mover upside
  // means the optimistic branch may account for much of a move's appeal.
  const verify=mode==='v18' && child.n===1 ? 2*(1-child.value) : 0;
  return p*(0.25+u+verify)/child.n;
}

// Search on a projected board. The root uses the official legal decision
// set. Within the tree a repeated position is approximated as a draw.
export async function focusSearch(game,{mode,stop,limit,maxPlies}) {
  const pos=game.position.clone();
  if(pos.layout) throw Error('player view required');
  const legal=game.legalMoves(), win=immediate(pos,legal);
  if(win!==null) return {move:decisionCode(win),algorithm:'immediate',depth:1,simulations:0,score:1,root:[]};
  const root={n:0,value:neural(pos),rows:prior(pos,legal,mode==='v16p')};
  let nodes=0,depth=0,chances=0;
  const path=game._keys.slice();
  const verify=mode==='v18';
  function makeChild(m,item,ply) {
    const undo=pos.makeMove(m,item.type);
    const key=pos.key();
    const lost=!hasLegalMove(pos);
    const draw=!lost && (pos.limitCount>=120 || pos.board.every(v=>Math.abs(v)<=1)
      || (!undo.target && !item.type && path.indexOf(key)!==-1 && (ply>1 || path.indexOf(key)!==path.lastIndexOf(key))));
    const value=lost?-1:draw?0:neural(pos);
    item.child={key,n:1,value,final:lost||draw};
    nodes++;
    depth=Math.max(depth,ply);
    pos.unmakeMove(undo);
  }
  function walk(node,ply) {
    if(node.final || ply>=maxPlies) {node.n++;node.final=true;return;}
    if(!node.rows) {
      const moves=legalMoves(pos);
      if(immediate(pos,moves)!==null) {
        node.value=1; node.final=true; node.n++; return;
      }
      node.rows=prior(pos,moves,mode==='v16p');
    }
    let edge,high=-Infinity;
    const u=1.45*Math.sqrt(node.n+1);
    for(const row of node.rows) {
      if(row.final) continue;
      const score=(row.n?row.value:node.value-0.12)+u*row.p/(1+row.n);
      if(score>high) {edge=row;high=score;}
    }
    if(!edge) { node.final=true;return; }
    if(!edge.list) {
      edge.list=outcomes(pos,edge.m);
      if(edge.list.length>1) chances++;
      for(const item of edge.list) makeChild(edge.m,item,ply+1);
    } else {
      let chosen,priority=-1;
      for(const item of edge.list) {
        if(item.child.final) continue;
        const merit=revealPriority(item,mode);
        if(merit>priority) {chosen=item;priority=merit;}
      }
      const undo=pos.makeMove(edge.m,chosen.type);
      path.push(chosen.child.key);
      walk(chosen.child,ply+1);
      path.pop();
      pos.unmakeMove(undo);
    }
    edge.n++;
    edge.value=0;
    edge.final=true;
    for(const item of edge.list) {
      edge.value-=item.p*item.child.value;
      if(!item.child.final) edge.final=false;
    }
    // Conservative backup only while some public outcomes have no reply.
    // Keep the unadjusted mean for diagnostics. Never discount proven results.
    if(verify){
      edge.mean=edge.value;
      edge.exposure=replyExposure(edge.list);
      edge.value=Math.max(-1,edge.mean-0.12*edge.exposure);
    }
    node.n++;
    let best=-2;
    node.final=true;
    for(const row of node.rows) {
      if(row.n) best=Math.max(best,row.value);
      if(!row.final) node.final=false;
    }
    node.value=best;
    if(best>=1) node.final=true;
  }
  while(!root.final && nodes<limit && !stop() && root.n<limit) {
    walk(root,0);
    if(root.n%128===0) await new Promise(r=>setImmediate(r));
  }
  const rows=root.rows.filter(r=>r.n).map(r=>({
    move:decisionCode(r.m),visits:r.n,value:r.value,prior:r.p,
    ...(verify?{mean:r.mean,exposure:r.exposure}:{}),
    merit:r.value+(r.final?0:(1-r.value**2)*(0.045*Math.log(r.p+0.005)-0.1/Math.sqrt(r.n))),
  })).sort((a,c)=>c.merit-a.merit);
  return {move:rows[0]?.move??decisionCode(root.rows[0].m),score:rows[0]?.value??root.value,
    depth,simulations:nodes,root:rows,chances,algorithm:verify?'reply-check':'focus'};
}
