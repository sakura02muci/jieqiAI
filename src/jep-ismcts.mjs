#!/usr/bin/env node
/**
 * Information-set MCTS for complete Jieqi, speaking the public JEP protocol.
 * Rules and observation projection come from the vendored jieqi-standard reference.
 */
import { appendFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import {
  BLACK, DARK, Game, Position, RED, POOL_TYPES, sideName, UNKNOWN,
  decisionCode, moveTo, moveFrom, uniformInt,
} from '../vendor/jieqi/standard/reference/src/index.js';

export const ENGINE = 'jieqi-ismcts';
import { pathToFileURL } from 'node:url';
import { solveLocal } from './regret.mjs';
import { immediate, rootPlan, gate, tacticalValue, tacticalOrder } from './tactics.mjs';
import {chanceSearch} from './chance.mjs';
import {Expert} from './expert.mjs';
import {neural} from './neural.mjs';
import {focusSearch,prior} from './focus.mjs';
import {searchV9} from './ismcts-v9.mjs';
export const modes = ['v10','v18','v16p','v16b','v16s','v9','v8','v8flat','v8delta','v8uniform','v8noexp','v8nofinal','v8sample','v7','v7lite','v2','v3','v4','v5','v5d','v6','v6plain','v6always','v6eval','v6mate'];
const VALUE = [0, 0, 230, 230, 420, 900, 450, 100, 0];

function rngFor(seed) {
  let state = seed >>> 0 || 1;
  return {
    nextUint32() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    },
  };
}


// Copy-on-write history. Existing stretch snapshots are read-only in the reference Game.
function fork(base) {
  return Object.assign(Object.create(Game.prototype),base,{
    position:base.position.clone(),history:base.history.slice(),
    _keys:base._keys.slice(),_stretch:base._stretch.slice(),_forbidden:null,
  });
}

export function viewOf(arbiter, side) {
  const start = arbiter.start.clone();
  start.layout = null;
  const moves = arbiter.history.map(e=>arbiter.codeFor(e,sideName(side)));
  return Game.fromMoves(start,moves,{rules:arbiter.rules.id});
}

// Dark pieces never move without revealing. Sample the current pools without
// replacement, including identities of previously captured unknown pieces.
export function determinize(base, observedMoves, seed) {
  if (base.position.layout || base.start.layout || base.history.length !== observedMoves.length)
    throw new Error('expected a projected game');
  const rng = rngFor(seed);
  const game = fork(base);
  const pos = game.position;
  pos.layout = new Int8Array(90);
  for (const side of [RED, BLACK]) {
    const pool = pos.pools[side === RED ? 0 : 1];
    const bag = [];
    for (const type of POOL_TYPES) for (let j=0;j<pool[type];j++) bag.push(type);
    for (let j=bag.length-1;j>0;j--) {
      const k = uniformInt(rng,j+1);
      [bag[j],bag[k]] = [bag[k],bag[j]];
    }
    for (let p=0;p<90;p++) if (pos.board[p]===side*DARK) pos.layout[p]=bag.pop();
    for (const e of base.history) if (e.captured===UNKNOWN && e.side===-side) {
      const captured = bag.pop();
      if (!captured) throw new Error('inconsistent capture pool');
      pool[captured]--;
      game.history[e.index] = {...e,captured};
    }
  }
  // Repetition keys contain pools. A private capture precedes the entire
  // reversible stretch, so the same pool correction applies to every key.
  if (base.history.some(e=>e.captured===UNKNOWN)) {
    const suffix = pos.key().split(' ').slice(2).join(' ');
    game._keys = base._keys.map(k=>k.split(' ').slice(0,2).join(' ')+' '+suffix);
  }
  return game;
}

/** Information key contains only the acting player's observed move history. */
export function informationKey(game, side) {
  return `${side}|${game.history.map((entry) => game.codeFor(entry, sideName(side))).join(',')}`;
}

// For a sampled game the arbiter pool has already dropped both sides'
// captures. Restore the hidden identities for the owner of each lost piece.
export function actorPosition(game,side) {
  if(!game.position.layout) throw Error('sampled position required');
  const pos=game.position.clone();
  pos.layout=null;
  if(!game.rules.modifiers.has('open-capture')) {
    for(const e of game.history) if(e.side===-side && e.captured>0) pos.pools[side===RED?0:1][e.captured]++;
  }
  return pos;
}

function evaluate(position) {
  let score = 0;
  const redGeneral = position.generalPoint(RED);
  const blackGeneral = position.generalPoint(BLACK);
  const poolValue = (side) => {
    const pool = position.pools[side === RED ? 0 : 1];
    let count = 0;
    let material = 0;
    for (const type of POOL_TYPES) {
      count += pool[type];
      material += pool[type] * VALUE[type];
    }
    return count ? material / count : 0;
  };
  const darkAverage = [poolValue(RED), poolValue(BLACK)];
  for (let p = 0; p < position.board.length; p++) {
    const piece = position.board[p];
    if (!piece) continue;
    const side = Math.sign(piece);
    const isDark = Math.abs(piece) === DARK;
    const type = isDark && position.layout ? position.layout[p] : Math.abs(piece);
    let value = isDark && !position.layout ? darkAverage[side === RED ? 0 : 1] : VALUE[type] || 0;
    if (!isDark && type === 7) {
      const row = Math.floor(p / 9);
      const crossed = side === RED ? row >= 5 : row <= 4;
      value += crossed ? 50 : 0;
    }
    if (!isDark && type >= 2 && type <= 7) {
      const col = p % 9;
      const row = Math.floor(p / 9);
      const enemy = side === RED ? blackGeneral : redGeneral;
      const distance = Math.abs(col - (enemy % 9)) + Math.abs(row - Math.floor(enemy / 9));
      value += Math.max(0, 10 - distance) * (type === 5 ? 3 : type === 4 ? 2 : 1);
    }
    score += side * value;
  }
  return Math.tanh(score / 1800);
}

function resultValue(game) {
  if (game.result.outcome === 'draw') return 0;
  return game.result.outcome === 'red-win' ? 1 : -1;
}

// Move ordering never inspects sampled identities. Dark targets have a fixed prior.
function priority(board,m) {
  const target = Math.abs(board[moveTo(m)]), piece = Math.abs(board[moveFrom(m)]);
  return (target===DARK?340:VALUE[target]) + (piece===DARK?30:0)
    - (target?VALUE[piece]*0.06:0) + (4-Math.abs(moveTo(m)%9-4));
}
function ordered(game) {
  const b = game.position.board;
  return game.legalMoves().sort((a,c)=>priority(b,c)-priority(b,a));
}
function after(game,move) {
  const next = fork(game);
  next.play(move);
  return next;
}
function value(game) {
  return game.result ? resultValue(game) : evaluate(game.position);
}

// Iterative deepening once the board is fully revealed. Complete iterations only.
async function solvedBoard(game,stop,limit,assess=value) {
  let nodes=0,depth=0,best=decisionCode(ordered(game)[0]),score=game.turn*value(game);
  const abort = Symbol();
  function visit(g,d,alpha,beta) {
    if (nodes>=limit || stop()) throw abort;
    nodes++;
    if (g.result || !d) return {score:g.turn*assess(g)};
    const moves = ordered(g).map(decisionCode);
    if (g===game) moves.unshift(...moves.splice(moves.indexOf(best),1));
    let high=-Infinity, move;
    for (const m of moves) {
      const s = -visit(after(g,m),d-1,-beta,-alpha).score;
      if (s>high) { high=s; move=m; }
      alpha=Math.max(alpha,s);
      if (alpha>=beta) break;
    }
    return {score:high,move};
  }
  for (let d=1;d<=8;d++) {
    try {
      const result = visit(game,d,-2,2);
      depth=d; best=result.move; score=result.score;
      if (score===1) break;
    } catch (e) { if (e===abort) break; throw e; }
    await new Promise(r=>setImmediate(r));
  }
  return {move:best,score,depth,simulations:nodes,informationSets:0,root:[],algorithm:'alpha-beta'};
}

export async function search(base,observedMoves,{mode='v3',simulations=1500,maxPlies=8,evalCap=Infinity,
  seed=randomInt(1,0x7fffffff),deadline=Infinity,shouldStop=()=>false}={}) {
  if (base.result) return null;
  if (base.position.layout || base.start.layout || !modes.includes(mode)) throw new Error('invalid view or mode');
  const side=base.turn;
  const start=Date.now();
  const stop=()=>shouldStop() || Date.now()>=deadline;
  if(['v9','v16b','v16s'].includes(mode)) return searchV9(base,observedMoves,{
    stop,limit:simulations,maxPlies,seed,determinize,viewOf,informationKey,
    beliefState:mode==='v16b'?'resample':mode==='v16s'?'sham':false,
  });
  if(mode==='v8sample'){
    const rng=rngFor(seed);
    return focusSearch(base,{mode,stop,limit:simulations,maxPlies,evalCap,random:()=>rng.nextUint32()/4294967296});
  }
  if(mode==='v18'||mode.startsWith('v8')) return focusSearch(base,{mode,stop,limit:simulations,maxPlies,evalCap});
  if(mode.startsWith('v7')) return chanceSearch(base,{mode,stop,limit:simulations,maxPlies});
  const rng=rngFor(seed);
  const sample=()=>determinize(base,observedMoves,rng.nextUint32());
  if(mode==='v10'||mode==='v16p') {
    const hidden=base.position.board.includes(DARK)||base.position.board.includes(-DARK);
    if(!hidden) return chanceSearch(base,{mode,stop,limit:simulations,maxPlies});
    const cut=start+0.82*(deadline-start);
    const plan=await focusSearch(base,{mode,stop:()=>stop()||Date.now()>=cut,
      limit:Math.max(1,Math.floor(simulations*0.82)),maxPlies});
    if(plan.root.length<2 || stop() || plan.root[0].merit-plan.root[1].merit>0.16
       || Math.abs(plan.score)>0.98) return plan;
    const rows=plan.root.slice(0,3).filter(r=>r.merit>=plan.root[0].merit-0.16);
    const actions=rows.map(r=>r.move);
    if(actions.length<2) return plan;
    // Recheck close decisions using two independent deals per regret update.
    // We recover the leaf actor's own pool by restoring their unknown losses.
    const local=await solveLocal({method:'E',actions,sample,play:after,
      replies:g=>{
        const moves=g.legalMoves(), mate=immediate(g.position,moves);
        return mate!==null?[decisionCode(mate)]:prior(g.position,moves).slice(0,3).map(r=>decisionCode(r.m));
      },
      key:g=>informationKey(g,g.turn),
      payoff:g=>g.result?side*resultValue(g):side*g.turn*neural(actorPosition(g,g.turn)),
      stop,iterations:Math.max(0,Math.floor((simulations-plan.simulations)/2))});
    let pick=0;
    if(local.rounds>=4) {
      const merit=rows.map((r,i)=>r.merit+0.085*local.policy[i]);
      pick=merit.indexOf(Math.max(...merit));
    }
    return {...plan,algorithm:'belief',local,changed:pick!==0,move:rows[pick].move,score:rows[pick].value,
      simulations:plan.simulations+2*local.rounds};
  }
  const v6=mode.startsWith('v6');
  const enhanced=v6 && mode!=='v6mate';
  const planRoot=enhanced && mode!=='v6eval';
  const assess=enhanced ? g=>g.result?resultValue(g):tacticalValue(g.position) : value;
  const order=enhanced?tacticalOrder:ordered;
  let moves=ordered(base);
  const fallback={move:decisionCode(moves[0]),score:side*value(base),depth:0,simulations:0,informationSets:0,root:[]};
  if (stop()) return fallback;
  const dark=base.position.board.some(v=>Math.abs(v)===DARK);
  if (v6) {
    const win=immediate(base.position,moves);
    if (win!==null) return {...fallback,move:decisionCode(win),algorithm:'immediate',depth:1,score:1};
  }
  if (!dark && mode!=='v2') return solvedBoard(base,stop,simulations,assess);
  const plan=planRoot?rootPlan(base,moves,stop):null;
  if(plan) {
    moves=plan.map(r=>r.m);
    fallback.move=decisionCode(moves[0]);
    fallback.algorithm='prior';
    if(moves.length===1 || stop()) return fallback;
  }
  // v2 evaluates each legal action over the same sequence of sampled deals.
  if (mode==='v2') {
    const totals=moves.map(()=>0);
    let n=0;
    while (n<simulations && !stop()) {
      const world=sample();
      for (let i=0;i<moves.length;i++) totals[i]+=side*value(after(world,decisionCode(moves[i])));
      if (++n%4===0) await new Promise(r=>setImmediate(r));
    }
    if (!n) return fallback;
    const i=totals.indexOf(Math.max(...totals));
    return {...fallback,move:decisionCode(moves[i]),depth:1,score:totals[i]/n,simulations:n};
  }
  const tree=new Map();
  const rootKey=informationKey(base,side);
  const hybrid=plan?gate(plan,mode):mode!=='v3' && moves.length>1;
  const begin=plan?Date.now():start;
  const cut=hybrid && deadline!==Infinity ? begin+0.60*(deadline-begin) : deadline;
  const count=hybrid ? Math.ceil(simulations*0.7) : simulations;
  let done=0,depth=0;
  while (done<count && !stop() && Date.now()<cut) {
    const game=sample(),path=[];
    let expanded=false;
    while (!game.result && path.length<maxPlies && !expanded) {
      const key=path.length?informationKey(game,game.turn):rootKey;
      let node=tree.get(key);
      if (!node) {
        const legal=path.length?order(game):moves;
        node={n:0,edges:legal.map((m,i)=>({move:decisionCode(m),n:0,total:0,
          prior:!path.length && plan ? Math.tanh((plan[i].prior-plan[0].prior)/420) : priority(game.position.board,m)/500}))};
        tree.set(key,node);
      }
      // Progressive widening gives forcing moves early visits.
      const width=Math.min(node.edges.length,3+Math.floor(2*Math.sqrt(node.n)));
      let chosen,high=-Infinity;
      for (let i=0;i<width;i++) {
        const edge=node.edges[i];
        if (!edge.n) {chosen=edge; expanded=true; break;}
        const u=edge.total/edge.n+0.38*Math.sqrt(Math.log(node.n+1)/edge.n)+0.25*edge.prior/(edge.n+1);
        if (u>high) {high=u; chosen=edge;}
      }
      path.push([node,chosen,game.turn]);
      game.play(chosen.move);
    }
    depth=Math.max(depth,path.length);
    for (let ply=path.length;ply<maxPlies && !game.result;ply++) {
      const legal=order(game);
      const k=rng.nextUint32()%10 ? 0 : uniformInt(rng,Math.min(4,legal.length));
      game.play(decisionCode(legal[k]));
    }
    const v=assess(game);
    for (const [node,edge,player] of path) {
      node.n++; edge.n++; edge.total+=player*v;
    }
    if (++done%8===0) await new Promise(r=>setImmediate(r));
  }
  const root=tree.get(rootKey);
  if (!root) return fallback;
  const ranked=root.edges.map(e=>({move:e.move,visits:e.n,value:e.n?e.total/e.n:null,
    ...(plan?{merit:e.n?e.total/(e.n+5)+e.prior*0.86:-Infinity}:{})}))
    .sort((a,b)=>plan ? b.merit-a.merit : b.visits-a.visits || b.value-a.value);
  let best=ranked[0],local=null;
  if (hybrid && done>=2 && !stop()) {
    const actions=ranked.filter(x=>x.visits).slice(0,4).map(e=>e.move);
    local=await solveLocal({
      method:mode==='v4'?'C':mode==='v5d'?'D':'E', actions,sample,play:after,
      replies:g=>order(g).slice(0,3).map(decisionCode), key:g=>informationKey(g,g.turn),
      payoff:g=>side*assess(g),stop,iterations:Math.floor((simulations-done)/2)
    });
    if (local.rounds>=2) {
      const weights=local.policy.map((p,i)=>plan?ranked[i].merit+0.24*p:p*0.65+0.35*ranked[i].visits/ranked[0].visits);
      best=ranked[weights.indexOf(Math.max(...weights))];
    }
  }
  return {move:best.move,score:best.value, ...(plan?{algorithm:hybrid?'hybrid':'ismcts',changed:best!==ranked[0]}:{}),depth:Math.max(depth,local?.rounds?2:0),
    simulations:done+2*(local?.rounds??0),informationSets:tree.size,root:ranked,local};
}

async function protocol(mode='v10') {
  const expert=mode==='expert'?new Expert():null;
  if(expert) await expert.open();
  if (!expert && !modes.includes(mode)) throw new Error('invalid engine version');
  const defaultNodes=/^v(7|8|9|10|16|18)/.test(mode)?100000:1500;
  const state = { start: null, moves: [], rules: 'jieqi', view: 'public', options: { simulations: defaultNodes, max_plies: 8 }, searching: null };
  const send = (message) => stdout.write(JSON.stringify(message) + '\n');
  const fail = (code, message) => send({ type: 'error', code, message });
  const stats={decisions:0,localMoves:0,rounds:0,alphaBeta:0,immediate:0,prior:0,changed:0};
  const evalCap=Number(process.env.JIEQI_EVAL_CAP||Infinity);
  if(mode.startsWith('v8')) Object.assign(stats,{evaluations:0,revisits:0,capped:0,maxEvaluations:0});
  const handlers = {
    hello() {
      send({ type: 'hello', protocol: 'jep', engine: { name: ENGINE+'-'+mode, author: 'Course project', version: mode },
        rules: ['jieqi', 'jieqi+open-capture', 'jieqi+confined', 'jieqi+open-capture+confined', 'jieqi+confined+open-capture'],
        views: ['red', 'black', 'public'], features: ['line'],
        options: [
          { name: 'simulations', kind: 'integer', default: defaultNodes, min: 1, max: 1000000 },
          { name: 'max_plies', kind: 'integer', default: 8, min: 4, max: 120 },
        ] });
    },
    option(message) {
      if (!Number.isInteger(message.value) || !Object.hasOwn(state.options,message.name)
        || message.value < (message.name==='max_plies'?4:1) || message.value > (message.name==='max_plies'?120:1000000)) return fail('bad-option', 'unknown or invalid option');
      state.options[message.name] = message.value;
    },
    newgame(message) {
      state.start = null;
      state.moves = [];
      state.rules = message.rules || 'jieqi';
    },
    position(message) {
      try {
        state.rules = message.rules || state.rules;
        state.start = message.start;
        state.moves = [...(message.moves || [])];
        state.view = message.view || 'public';
        const start = Position.parse(state.start);
        if (start.layout || !['public','red','black'].includes(state.view)) throw new Error('invalid view or layout');
        const check = Game.fromMoves(start,state.moves,{rules:state.rules});
        if (check.history.some((e,i)=>check.codeFor(e,state.view)!==state.moves[i])) throw new Error('private disclosure');
      } catch (error) {
        state.start = null;
        fail('bad-position', error.message);
      }
    },
    play(message) {
      if (!state.start) return fail('bad-position', 'no position has been set');
      try {
        state.moves.push(message.move);
        const check = Game.fromMoves(Position.parse(state.start),state.moves,{rules:state.rules});
        if(check.codeFor(check.history.at(-1),state.view)!==message.move) throw new Error('private disclosure');
      } catch (error) {
        state.moves.pop();
        fail('illegal-move', error.message);
      }
    },
    go(message) {
      if (!state.start) return fail('bad-position', 'no position has been set');
      if (state.searching) return fail('busy', 'search is already running');
      let base;
      try {
        base = Game.fromMoves(Position.parse(state.start), state.moves, { rules: state.rules });
      } catch (error) {
        return fail('bad-position', error.message);
      }
      if (base.result) return fail('bad-position', `game is over (${base.result.reason})`);
      const id = message.id;
      const limits = message.limits || {};
      const simulations = Math.max(1, Math.min(limits.nodes ?? state.options.simulations, 1000000));
      const timeMs = limits.time_ms ?? 2000;
      const deadline = Date.now() + Math.max(1, timeMs);
      const token = { stop: false };
      state.searching = token;
      const maxPlies = limits.depth
        ? Math.min(state.options.max_plies, Math.max(4, limits.depth * 2)) : state.options.max_plies;
      const started = Date.now();
      (expert?expert.think(base,timeMs,limits):search(base, state.moves, { mode, simulations, maxPlies, evalCap, deadline, shouldStop: () => token.stop }))
        .then((result) => {
          state.searching = null;
          if (!result) return send({ type: 'resign', ...(id === undefined ? {} : { id }) });
          stats.decisions++;
          if(mode.startsWith('v8')) {
            const n=result.evaluations??0;
            stats.evaluations+=n;
            stats.revisits+=result.revisits??0;
            if(n===evalCap) stats.capped++;
            stats.maxEvaluations=Math.max(stats.maxEvaluations,n);
          }
          if (result.algorithm==='immediate') stats.immediate++;
          if (result.algorithm==='prior') stats.prior++;
          if (result.changed) stats.changed++;
          if (result.local?.rounds>=2) stats.localMoves++;
          stats.rounds+=result.local?.rounds??0;
          if (result.algorithm==='alpha-beta') stats.alphaBeta++;
          const score = { ev: (result.score + 1) / 2 };
          send({ type: 'info', depth: result.depth, nodes: result.simulations,
            time_ms: Date.now() - started, score, line: [result.move], ...(id === undefined ? {} : { id }) });
          send({ type: 'move', move: result.move, score, ...(id === undefined ? {} : { id }) });
        })
        .catch((error) => {
          state.searching = null;
          fail('internal', error.stack || error.message);
        });
    },
    stop() {
      if (state.searching) state.searching.stop = true;
    },
    ping(message) {
      send({ type: 'pong', ...(message.id === undefined ? {} : { id: message.id }) });
    },
    result() {
      if (process.env.JIEQI_STATS) appendFileSync(process.env.JIEQI_STATS,
        JSON.stringify({mode,rssKiB:process.resourceUsage().maxRSS,...stats})+'\n');
    },
    offer() { send({ type: 'reply', kind: 'draw', accept: false }); },
    quit() { expert?.engine.send({type:'quit'}); process.exit(0); },
  };
  const input = createInterface({ input: stdin });
  input.on('close',()=>expert?.close());
  input.on('line', (line) => {
    try {
      const message = JSON.parse(line);
      const handler = Object.hasOwn(handlers,message.type) && handlers[message.type];
      if (!handler) return fail('unknown-type', `unknown message type ${message.type}`);
      if (state.searching && !['stop', 'ping', 'quit'].includes(message.type)) return fail('busy', `cannot handle ${message.type} while searching`);
      handler(message);
    } catch (error) {
      fail('bad-message', error.message);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await protocol(process.argv[2]);
