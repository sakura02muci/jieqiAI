import {
  DARK, GENERAL, POOL_TYPES, RED, SOLDIER, generalInDanger,
  hasLegalMove, isSafe, kindAt, moveFrom, moveTo, pieceMoves, pseudoMoves
} from '../vendor/jieqi/standard/reference/src/index.js';

const price = [0,0,210,235,435,950,465,115,340];
const forward = (side,p)=>side===RED ? Math.floor(p/9) : 9-Math.floor(p/9);
const central = p=>4-Math.abs(4-p%9);
const active = (t,p,side)=>{
  const rank=forward(side,p);
  if (t===GENERAL) return -18*rank;
  if (t===SOLDIER) return rank>=5?65+central(p)*7:rank*5;
  return central(p)*(t===4?10:4)+Math.min(rank,7)*5;
};

export function immediate(pos,moves) {
  for (const m of moves) {
    if (Math.abs(pos.board[moveFrom(m)])===DARK) continue;
    const undo=pos.makeMove(m);
    const won=!hasLegalMove(pos);
    pos.unmakeMove(undo);
    if(won) return m;
  }
  return null;
}

// Public board only. After an enemy capture, ask whether a legal recapture
// exists. A dark attacker occupies the square as a blocker regardless of type.
function recapture(pos,m) {
  const b=pos.board, a=moveFrom(m), z=moveTo(m), attacker=b[a], victim=b[z];
  const side=Math.sign(victim);
  b[a]=0; b[z]=attacker;
  let defended=false;
  const list=[];
  for (let p=0;p<90 && !defended;p++) if(b[p]*side>0) {
    list.length=0;
    pieceMoves(b,p,list,true,pos.confined);
    for(const r of list) if(moveTo(r)===z && isSafe(b,side,r,pos.confined)) {defended=true;break;}
  }
  b[a]=attacker; b[z]=victim;
  return defended;
}

function threat(pos,side,moves) {
  const b=pos.board;
  let best=0;
  for(const m of moves) {
    const v=Math.abs(b[moveTo(m)]);
    if (!v || v===GENERAL || price[v]<=best || !isSafe(b,side,m,pos.confined)) continue;
    const cost=price[Math.abs(b[moveFrom(m)])];
    best=Math.max(best,price[v]-(cost && recapture(pos,m)?cost*0.87:0));
  }
  return best;
}

// For a sampled leaf only: the true value in that sample is integrated over
// the root player's belief. Never use this function to order opponent actions.
export function tacticalValue(pos) {
  const b=pos.board;
  let score=0;
  for (let p=0;p<90;p++) if (b[p]) {
    const side=Math.sign(b[p]),t=Math.abs(b[p]);
    score+=side*(t===DARK?price[pos.layout?.[p]||DARK]:price[t]+active(t,p,side));
  }
  for(const side of [RED,-RED]) {
    const moves=pseudoMoves(b,side,false,[],pos.confined);
    const check=generalInDanger(b,side,pos.confined);
    score+=side*(moves.length*3-(check?92:0)+threat(pos,side,moves)*(side===pos.turn?0.76:0.16));
  }
  return Math.tanh(score/1650);
}

function distribution(pos,side) {
  const pool=pos.pools[side===RED?0:1];
  const types=POOL_TYPES.filter(t=>pool[t]);
  const count=types.reduce((n,t)=>n+pool[t],0);
  return types.map(t=>[t,pool[t]/count]);
}

// Integrate the moving piece's possible identities exactly. The immediate
// value of a captured dark piece uses the other colour's independent pool.
export function rootPlan(game,moves,stop=()=>false) {
  const pos=game.position,b=pos.board,side=pos.turn;
  if(pos.layout) throw Error('rootPlan requires the acting player view');
  const reveals=distribution(pos,side);
  const targets=distribution(pos,-side);
  const avg=targets.reduce((v,[t,p])=>v+p*price[t],0);
  const rows=[];
  for(const m of moves) {
    const from=moveFrom(m),to=moveTo(m),piece=Math.abs(b[from]),target=Math.abs(b[to]);
    const hidden=piece===DARK;
    const outcomes=hidden?reveals:[[piece,1]];
    const gain=target===DARK?avg:price[target];
    let expected=0,mate=0,checks=0;
    for(const [type,prob] of outcomes) {
      const undo=pos.makeMove(m,hidden?type:0);
      const inCheck=generalInDanger(b,-side,pos.confined);
      if (inCheck) checks+=prob;
      if (!hasLegalMove(pos)) mate+=prob;
      const theirMoves=pseudoMoves(b,-side,false,[],pos.confined);
      const risk=threat(pos,-side,theirMoves);
      const ourMoves=pseudoMoves(b,side,false,[],pos.confined);
      const chance=threat(pos,side,ourMoves);
      const delta=active(type,to,side)-(hidden?0:active(piece,from,side));
      expected+=prob*(gain+delta+(hidden?40:0)+(inCheck?95:0)
        +3*(ourMoves.length-theirMoves.length)+0.18*chance-0.93*risk);
      pos.unmakeMove(undo);
    }
    rows.push({m,prior:expected+2200*mate,checks,mate,loss:0,
      uncertain:(hidden && reveals.length>1)||(target===DARK && targets.length>1)});
    if (stop()) break;
  }
  rows.sort((a,b)=>b.prior-a.prior);
  // Verify the best candidates against all immediate revealed replies.
  // Reuse one check per distinct resulting type; hidden captures cannot
  // change the legality of those replies.
  for(const row of rows.slice(0,10)) {
    if(stop()) break;
    const piece=Math.abs(b[moveFrom(row.m)]);
    for(const [t,p] of piece===DARK?reveals:[[piece,1]]) {
      const undo=pos.makeMove(row.m,piece===DARK?t:0);
      const replies=pseudoMoves(b,-side,false,[],pos.confined)
        .filter(m=>Math.abs(b[moveFrom(m)])!==DARK && isSafe(b,-side,m,pos.confined));
      if (immediate(pos,replies)!==null) row.loss+=p;
      pos.unmakeMove(undo);
    }
    row.prior-=2200*row.loss;
    row.checked=true;
  }
  // Unchecked alternatives must not displace a safe move solely because the
  // clock expired partway through the second pass.
  const verified=rows.filter(r=>r.checked);
  const shortlist=verified.some(r=>!r.loss)?verified.filter(r=>!r.loss):verified.length>=2?verified:rows;
  return shortlist.sort((a,b)=>b.prior-a.prior);
}

// No pools, sampled layouts or private captures enter move ordering below the root.
export function tacticalOrder(game) {
  const pos=game.position,b=pos.board,side=pos.turn;
  const scored=game.legalMoves().map(m=>{
    const a=moveFrom(m),z=moveTo(m),piece=Math.abs(b[a]),target=Math.abs(b[z]);
    let s=price[target]-(target?price[piece]*0.16:0);
    if (piece===DARK) s+=kindAt(b,a)===SOLDIER?58:25;
    else {
      const undo=pos.makeMove(m);
      if (generalInDanger(b,-side,pos.confined)) s+=hasLegalMove(pos)?175:5000;
      pos.unmakeMove(undo);
      s+=active(piece,z,side)-active(piece,a,side);
    }
    return {m,s};
  });
  return scored.sort((a,b)=>b.s-a.s).map(row=>row.m);
}

export function gate(rows,mode) {
  if(rows.length<2 || mode==='v6plain') return false;
  if(mode==='v6always') return true;
  return rows[0].prior-rows[1].prior<=100 && rows.slice(0,2).some(r=>r.uncertain);
}
