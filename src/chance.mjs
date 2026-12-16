import {DARK,moveFrom,moveTo,decisionCode,pseudoMoves,isSafe,hasLegalMove,generalInDanger} from '../vendor/jieqi/standard/reference/src/index.js';
import {neural} from './neural.mjs';
import {immediate} from './tactics.mjs';

const cost=[0,0,200,220,430,970,490,105,340];
const order=[7,5,6,4,2,3];
const abort=Symbol();
function grade(b,m) {
  const a=moveFrom(m),z=moveTo(m),t=Math.abs(b[a]),v=Math.abs(b[z]);
  return (v?1000+cost[v]-cost[t]/8:0)+(t===DARK?30:0)+(a%9===0||a%9===8?2:0);
}

// Unknown captured identities stay in the projected pool until the next real
// observation. A move revealing a piece branches on its identity, never its square.
export async function chanceSearch(game,{mode,stop,limit,maxPlies}) {
  const pos=game.position.clone(),b=pos.board;
  if(pos.layout) throw Error('player view required');
  const roots=game.legalMoves().sort((a,c)=>grade(b,c)-grade(b,a));
  const mate=immediate(pos,roots);
  if(mate!==null) return {move:decisionCode(mate),algorithm:'immediate',depth:1,simulations:0,score:1,root:[]};
  let nodes=0, depth=0, chances=0, best=roots[0], score=0, ranked=[];
  const hint=new Map();
  function branch(m,d,q,alpha,beta,ply) {
    if(Math.abs(b[moveFrom(m)])!==DARK) {
      const undo=pos.makeMove(m);
      let v;
      if(!ply && !undo.target && game._keys.filter(k=>k===pos.key()).length>=2) v=0;
      else v=-visit(d,q,-beta,-alpha,ply+1);
      pos.unmakeMove(undo);
      return v;
    }
    const pool=pos.pools[pos.turn===1?0:1];
    let total=0;
    for(const t of order) total+=pool[t];
    if(!total) throw Error('empty reveal pool');
    let sum=0,left=total;
    chances++;
    for(const t of order) if(pool[t]) {
      const count=pool[t];
      left-=count;
      // All remaining child scores lie in [-1,1]. Narrow the window only
      // when even their most extreme values cannot change the cutoff.
      const lo=Math.max(-1,(alpha*total-sum-left)/count);
      const hi=Math.min(1,(beta*total-sum+left)/count);
      const undo=pos.makeMove(m,t);
      const v=-visit(d,q,-hi,-lo,ply+1);
      pos.unmakeMove(undo);
      sum+=count*v;
      if(sum+left<=alpha*total) return (sum+left)/total;
      if(sum-left>=beta*total) return (sum-left)/total;
    }
    return sum/total;
  }
  function visit(d,q,alpha,beta,ply) {
    if(nodes>=limit || (!(nodes%32) && stop())) throw abort;
    nodes++;
    const side=pos.turn;
    if(!hasLegalMove(pos)) return -1+ply*0.00001;
    if(pos.limitCount>=120) return 0;
    const check=generalInDanger(b,side,pos.confined);
    let high=-2;
    if(d<=0 && (!check || q<=0)) {
      high=neural(pos);
      if(q<=0 || high>=beta) return high;
      alpha=Math.max(alpha,high);
    }
    const quiet=d<=0 && !check;
    const key=d>0?pos.key():null, first=key?hint.get(key):null;
    const moves=pseudoMoves(b,side,quiet,[],pos.confined);
    moves.sort((a,c)=>(c===first?5000:grade(b,c))-(a===first?5000:grade(b,a)));
    let pick;
    for(const m of moves){
      if(quiet && Math.abs(b[moveFrom(m)])===DARK) continue;
      if(!isSafe(b,side,m,pos.confined)) continue;
      const s=branch(m,d-1,q-(d<=0?1:0),alpha,beta,ply);
      if(s>high) { high=s; pick=m; }
      if(s>=beta) break;
      if(s>alpha) alpha=s;
    }
    if(key && pick) hint.set(key,pick);
    return high;
  }
  const lite=mode==='v7lite';
  for(let d=1;d<=(lite?1:maxPlies);d++) {
    const rows=[];
    let high=-2,pick;
    try {
      for(const m of roots) {
        const s=branch(m,d-1,lite?0:3,Math.max(-1,high),1,0);
        rows.push({m,value:s});
        if(s>high) {high=s;pick=m;}
      }
    } catch(e) {
      if(e!==abort) throw e;
      if(!depth && pick) { best=pick;score=high; }
      break;
    }
    best=pick; score=high; depth=d;
    rows.sort((a,c)=>c.value-a.value);
    roots.splice(0,roots.length,...rows.map(x=>x.m));
    ranked=rows.map(r=>({move:decisionCode(r.m),value:r.value}));
    if(stop() || nodes>=limit || high>0.9998) break;
    await new Promise(r=>setImmediate(r));
  }
  return {move:decisionCode(best),depth,score,simulations:nodes,root:ranked,algorithm:'chance',chances};
}
