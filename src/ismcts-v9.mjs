// Information-set PUCT with coherent sampled layouts and a side-specific
// distilled policy/value. Every node key is made from what its actor observed.
import {decisionCode} from '../vendor/jieqi/standard/reference/src/index.js';

import {sampleForActor} from './belief-state.mjs';
import {neural} from './neural.mjs';
import {prior} from './focus.mjs';
import {immediate} from './tactics.mjs';

export function redPayoff(outcome) {
  return outcome==='draw'?0:outcome==='red-win'?1:-1;
}
export async function searchV9(base,observedMoves,{stop,limit,maxPlies,seed,determinize,viewOf,informationKey,beliefState=false}={}) {
  if(base.position.layout || base.start.layout) throw Error('player view required');
  const side=base.turn;
  const legal=base.legalMoves(),win=immediate(base.position,legal);
  if(win!==null) return {move:decisionCode(win),algorithm:'immediate',depth:1,simulations:0,score:1,root:[]};
  const nodes=new Map();
  let iterations=0,depth=0,probes=0;
  const evaluate=world=>world.result?redPayoff(world.result.outcome):world.turn*neural(viewOf(world,world.turn).position);
  let state=(seed>>>0)||1;
  const random=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return(state>>>0)/4294967296;};
  const makeNode=game=>{
    const actor=game.turn,view=viewOf(game,actor);
    const moves=game.legalMoves();
    const candidates=prior(view.position,moves);
    return {actor,visits:0,edges:candidates.map(r=>({move:decisionCode(r.m),prior:r.p,visits:0,total:0}))};
  };
  const rootKey=informationKey(base,side);
  const root=makeNode(base);
  nodes.set(rootKey,root);
  function select(node) {
    const scale=Math.sqrt(node.visits+1);
    let best,high=-Infinity;
    for(const edge of node.edges) {
      const q=edge.visits?edge.total/edge.visits:0;
      const u=q+1.65*edge.prior*scale/(1+edge.visits);
      if(u>high) {high=u;best=edge;}
    }
    return best;
  }
  while(iterations<limit&&!stop()) {
    const world=determinize(base,observedMoves,Math.floor(random()*0xffffffff));
    const path=[];
    let key=rootKey,node=root,ply=0;
    while(!world.result&&ply<maxPlies) {
      const edge=select(node);
      if(!edge) break;
      let probe;
      if(beliefState && node.actor!==side){
        // Opponent bandits learn only from their own projected belief.
        // Use an independent draw for the one-ply backup, never replace
        // the root simulation or let its private payoffs train this bandit.
        const {sampled}=sampleForActor(world,node.actor,
          Math.imul(++probes,0x9e3779b1)^seed,{viewOf,determinize});
        sampled.play(edge.move);
        probe=sampled;
      }else{
        path.push({node,edge,actor:node.actor});
      }
      world.play(edge.move);
      if(probe){
        // The sham arm also samples and plays, but backs up the root draw.
        node.visits++;edge.visits++;
        edge.total+=node.actor*evaluate(beliefState==='sham'?world:probe);
      }
      ply++;depth=Math.max(depth,ply);
      key=informationKey(world,world.turn);
      node=nodes.get(key);
      if(!node && !world.result) {
        node=makeNode(world);
        nodes.set(key,node);
        break;
      }
    }
    const result=evaluate(world);
    for(const {node:n,edge,actor} of path) {
      n.visits++;edge.visits++;edge.total+=actor*result;
    }
    iterations++;
    if(iterations%32===0) await new Promise(resolve=>setImmediate(resolve));
  }
  const rows=root.edges.map(e=>({move:e.move,visits:e.visits,value:e.visits?e.total/e.visits:0,prior:e.prior}))
    .sort((a,b)=>b.visits-a.visits||b.value-a.value);
  return {move:rows[0]?.move??decisionCode(legal[0]),score:rows[0]?.value??0,depth,simulations:iterations,informationSets:nodes.size,root:rows,...(beliefState?{probes,algorithm:beliefState==='sham'?'sham-puct':'belief-puct'}:{algorithm:'ismcts-puct'})};
}
