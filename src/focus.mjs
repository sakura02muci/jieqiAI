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
  if(mode==='v8delta') return p*(1+2*(item.delta??0))/child.n;
  if(mode==='v8flat') return p/child.n;
  const u=1-child.value**2;
  // child.value is in the responder's perspective. High mover upside
  // means the optimistic branch may account for much of a move's appeal.
  const verify=mode==='v18' && child.n===1 ? 2*(1-child.value) : 0;
  return p*(0.25+u+verify)/child.n;
}

// Independent draws with replacement from the remaining identity pool.
export function drawReveal(list,u) {
  for(const item of list) {
    u-=item.p;
    if(u<0) return item;
  }
  return list.at(-1);
}

// Search on a projected board. The root uses the official legal decision
// set. Within the tree a repeated position is approximated as a draw.
export async function focusSearch(game,{mode,stop,limit,maxPlies,evalCap=Infinity,random}) {
  const pos=game.position.clone();
  if(pos.layout) throw Error('player view required');
  const legal=game.legalMoves(), win=immediate(pos,legal);
  if(win!==null) return {move:decisionCode(win),algorithm:'immediate',depth:1,simulations:0,score:1,root:[]};
  if(evalCap!==Infinity&&(!Number.isSafeInteger(evalCap)||evalCap<1)) throw Error('invalid evaluation budget');
  let evaluations=1,revisits=0;
  function candidates(moves) {
    const rows=prior(pos,moves,mode==='v16p');
    // Preserve learned tie order and model computation in the probability ablation.
    const uniformSearch=mode==='v8uniform'||mode==='v8noexp';
    const uniformChoice=mode==='v8uniform'||mode==='v8nofinal';
    for(const row of rows) {
      row.searchP=uniformSearch?1/rows.length:row.p;
      row.finalP=uniformChoice?1/rows.length:row.p;
    }
    return rows;
  }
  const root={n:0,value:neural(pos),rows:candidates(legal)};
  let nodes=0,depth=0,chances=0;
  const sampled=mode==='v8sample';
  const path=game._keys.slice();
  const verify=mode==='v18';
  function makeChild(m,item,ply) {
    const undo=pos.makeMove(m,item.type);
    const key=pos.key();
    const lost=!hasLegalMove(pos);
    const draw=!lost && (pos.limitCount>=120 || pos.board.every(v=>Math.abs(v)<=1)
      || (!undo.target && !item.type && path.indexOf(key)!==-1 && (ply>1 || path.indexOf(key)!==path.lastIndexOf(key))));
    // Keep an expansion atomic. A partial reveal set must never reach the backup.
    if(!lost&&!draw) {
      if(evaluations>=evalCap) {pos.unmakeMove(undo);return false;}
      evaluations++;
    }
    const value=lost?-1:draw?0:neural(pos);
    item.child={key,n:1,value,final:lost||draw};
    nodes++;
    depth=Math.max(depth,ply);
    pos.unmakeMove(undo);
    return true;
  }
  function walk(node,ply) {
    if(node.final || ply>=maxPlies) {node.n++;node.final=true;return;}
    if(!node.rows) {
      const moves=legalMoves(pos);
      if(immediate(pos,moves)!==null) {
        node.value=1; node.final=true; node.n++; return;
      }
      node.rows=candidates(moves);
    }
    let edge,high=-Infinity;
    const u=1.45*Math.sqrt(node.n+1);
    for(const row of node.rows) {
      if(row.final) continue;
      const score=(row.n?row.value:node.value-0.12)+u*row.searchP/(1+row.n);
      if(score>high) {edge=row;high=score;}
    }
    if(!edge) { node.final=true;return; }
    let chosen;
    if(sampled && (edge.list?.length>1 || (!edge.list && Math.abs(pos.board[moveFrom(edge.m)])===DARK))) {
      edge.list??=outcomes(pos,edge.m);
      if(edge.list.length>1){
        if(!edge.n) chances++;
        const draw=drawReveal(edge.list,random());
        if(!draw.child) {
          if(!makeChild(edge.m,draw,ply+1)) return false;
        } else if(!draw.child.final) chosen=draw;
        draw.count=(draw.count??0)+1;
      } else if(!edge.n && !makeChild(edge.m,edge.list[0],ply+1)) return false;
    } else if(!edge.list) {
      const list=outcomes(pos,edge.m);
      for(const item of list) if(!makeChild(edge.m,item,ply+1)) return false;
      edge.list=list;
      if(list.length>1) chances++;
    } else {
      let priority=-1;
      for(const item of edge.list) {
        if(item.child.final) continue;
        const merit=revealPriority(item,mode);
        if(merit>priority) {chosen=item;priority=merit;}
      }
    }
    if(chosen) {
      const undo=pos.makeMove(edge.m,chosen.type);
      path.push(chosen.child.key);
      const before=chosen.child.value;
      const complete=walk(chosen.child,ply+1);
      path.pop();
      pos.unmakeMove(undo);
      if(complete===false) return false;
      if(edge.list.length>1) {
        revisits++;
        if(mode==='v8delta') chosen.delta=0.5*((chosen.delta??0)+Math.abs(chosen.child.value-before));
      }
    }
    edge.n++;
    edge.value=0;
    edge.final=edge.list.every(item=>item.child?.final);
    const empirical=sampled && !edge.final && edge.list.length>1;
    for(const item of edge.list) {
      if(!item.child) continue;
      edge.value-=(empirical?item.count/edge.n:item.p)*item.child.value;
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
    if(best>=1 && (!sampled || node.rows.some(r=>r.final&&r.value>=1))) node.final=true;
  }
  while(!root.final && nodes<limit && !stop() && root.n<limit) {
    if(evaluations>=evalCap||walk(root,0)===false) break;
    if(root.n%128===0) await new Promise(r=>setImmediate(r));
  }
  const rows=root.rows.filter(r=>r.n).map(r=>({
    move:decisionCode(r.m),visits:r.n,value:r.value,
    ...(verify?{mean:r.mean,exposure:r.exposure}:{}),
    merit:r.value+(r.final?0:(1-r.value**2)*(0.045*Math.log(r.finalP+0.005)-0.1/Math.sqrt(r.n))),
    prior:r.finalP,searchPrior:r.searchP,
  })).sort((a,c)=>c.merit-a.merit);
  return {move:rows[0]?.move??decisionCode(root.rows[0].m),score:rows[0]?.value??root.value,
    depth,simulations:nodes,root:rows,chances,evaluations,revisits,algorithm:verify?'reply-check':'focus'};
}
