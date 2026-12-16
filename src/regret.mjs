// The C / D / E updates mirror the Python endgame experiment.
const sum = v => v.reduce((a,b)=>a+b,0);
const add = (a,b) => a.map((x,i)=>x+b[i]);
const distance = (a,b) => sum(a.map((x,i)=>(x-b[i])**2));
const positive = v => v.map(x=>Math.max(0,x));
function normalize(v) {
  const s = sum(v);
  return v.map(x=>s ? x/s : 1/v.length);
}
export function project(v, floor) {
  if (sum(positive(v)) >= floor) return positive(v);
  let shift = 0, total = 0, k = 0;
  for (const x of [...v].sort((a,b)=>b-a)) {
    total += x;
    const offset = (floor-total)/++k;
    if (x+offset <= 0) break;
    shift = offset;
  }
  return positive(v.map(x=>x+shift));
}
export class Learner {
  constructor(n, method) {
    this.method = method;
    this.floor = 1;
    this.variance = 0;
    this.prev = this.total = Array(n).fill(0);
    this.policy = this.hat = this.old = this.theta = normalize(this.prev);
  }
  update(a,b) {
    const f = add(a,b).map(x=>x/2);
    if (this.method === 'C') {
      this.total = add(this.total,f);
      this.policy = normalize(positive(this.total));
      return;
    }
    const corrected = project(add(this.hat,f),this.floor);
    let threshold = (distance(this.hat,this.old)+distance(this.hat,this.theta))/4;
    if (this.method === 'E') {
      const noise = distance(a,b)/4;
      threshold += noise+this.variance;
      this.variance = noise;
    }
    if (distance(f,this.prev) > threshold+1e-14) this.floor++;
    this.prev = f;
    this.hat = corrected;
    this.old = this.theta;
    this.theta = project(add(corrected,f),this.floor);
    this.policy = normalize(this.theta);
  }
}

// Chance-sampled two-ply subgame. Each pair uses frozen policies. The opponent's
// counterfactual reach includes the probability of the root action.
export async function solveLocal({method, actions, sample, play, replies, key, payoff, stop, iterations}) {
  const root = new Learner(actions.length,method);
  const others = new Map();
  const weights = actions.map(()=>0);
  const dot = (p,values)=>sum(p.map((x,i)=>x*values[i]));
  function traverse(world) {
    const updates = new Map();
    const values = actions.map((move,i)=>{
      const child = play(world,move);
      if (child.result) return payoff(child);
      const id = key(child);
      if (!others.has(id)) {
        const moves = replies(child);
        others.set(id,{moves, learner:new Learner(moves.length,method)});
      }
      const {moves,learner} = others.get(id);
      const scores = moves.map(m=>payoff(play(child,m)));
      const ev = dot(learner.policy,scores);
      updates.set(learner,scores.map(x=>(ev-x)*root.policy[i]));
      return ev;
    });
    const ev = dot(root.policy,values);
    updates.set(root,values.map(x=>x-ev));
    return updates;
  }
  let rounds = 0;
  while (rounds < iterations && !stop()) {
    const a = traverse(sample()), b = traverse(sample());
    rounds++;
    root.policy.forEach((p,i)=>weights[i]+=p*rounds);
    for (const l of new Set([...a.keys(),...b.keys()])) {
      const zero = l.policy.map(()=>0);
      l.update(a.get(l)??zero,b.get(l)??zero);
    }
    if (!(rounds%4)) await new Promise(r=>setImmediate(r));
  }
  return {actions,policy:normalize(weights),rounds,sets:others.size+1,method,floor:root.floor};
}
