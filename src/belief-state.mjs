// Standard Jieqi. Reconstruct only the acting player's observed history.
// The result is a distribution over compatible worlds, not a prediction
// conditioned on the opponent's playing style.
import {sideName,UNKNOWN,TYPE_LETTERS,Game} from '../vendor/jieqi/standard/reference/src/index.js';

export function sampleForActor(world,actor,seed,{viewOf,determinize}){
  if(!world.position.layout)throw Error('search world required');
  const projection=viewOf(world,actor);
  if(projection.position.layout||projection.start.layout)throw Error('projected layout leaked');
  const observed=projection.history.map(e=>projection.codeFor(e,sideName(actor)));
  const sampled=determinize(projection,observed,seed);
  return {projection,observed,sampled};
}

// Exact marginal for any one unobserved loss (or remaining hidden square).
// Public reveals have already been subtracted by the reference referee.
export function marginal(game,side){
  if(game.position.layout||game.start.layout)throw Error('project history first');
  const {position:p}=game;
  const unknown=game.history.filter(e=>e.side===-side && e.captured===UNKNOWN).length;
  const total=p.poolSize(side);
  if(total!==p.darkCount(side)+unknown)throw Error('inconsistent history');
  return Array.from(p.pool(side).slice(2,8),n=>total?n/total:0);
}

// Project the capturer's information into all possible responder views.
// At most one unknown loss, so no approximation over identities is needed.
// The model conditions on disclosures but does not fit action likelihoods.
export function responseViews(capturer,viewOf) {
  const actor=capturer.turn;
  const codes=capturer.history.map(e=>capturer.codeFor(e,sideName(-actor)));
  if(capturer.start.layout||capturer.position.layout||!codes.at(-1)?.match(/:[A-Z]$/))
    throw Error('expected capturer perspective after dark capture');
  const unknown=codes.filter(s=>s.endsWith(':?')).length;
  if(unknown>1)throw Error('at most one unknown loss');
  const probs=unknown?marginal(capturer,-actor):[1];
  return probs.flatMap((p,i)=>{
    if(!p)return [];
    const identity=unknown?TYPE_LETTERS[i+2]:null;
    const history=codes.map(s=>s.endsWith(':?')?s.slice(0,-1)+identity:s);
    const full=Game.fromMoves(capturer.start.clone(),history,{rules:capturer.rules.id});
    const projected=viewOf(full,actor);
    const observed=projected.history.map(e=>projected.codeFor(e,sideName(actor)));
    if(!observed.at(-1).endsWith(':?'))throw Error('private disclosure');
    return [{identity,p,observed}];
  });
}
