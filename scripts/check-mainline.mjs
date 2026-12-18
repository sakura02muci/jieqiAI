// Reconstruct paired scores directly from the shuffled game records.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Position,seededLayout,validateRecord} from '../vendor/jieqi/standard/reference/src/index.js';

const bySeed=new Map(),all=new Set();
let total=0;
const pct=x=>(100*x).toFixed(2)+'%';
function check(dir,seed,engines,n,time,cap=0,measure=false){
  const read=file=>readFileSync('output/'+dir+'/'+file,'utf8').trim();
  const lines=file=>read(file).split(/\r?\n/).map(JSON.parse);
  const s=JSON.parse(read('summary.json'));
  const games=lines('games.jgrl');
  assert.deepEqual(s.engines,engines);
  assert.deepEqual([s.seed,s.games,games.length,s.verified,s.timeMs,s.evalCap??0,s.maxMoves,s.graceMs],
    [seed,n,n,n,time,cap,260,1500]);
  assert.deepEqual([s.errors,s.error],[[],null]);
  const pairs=new Map();
  let wins=0,draws=0;
  for(const g of games){
    assert.ok(validateRecord(g).ok);
    const {layout,seed:deal}=g.shuffle;
    assert.ok(deal.startsWith(seed+'-'));
    assert.equal(layout,seededLayout(Position.start(),deal));
    const {red,black}=g.tags;
    const i=engines.indexOf(red);
    assert.ok(i>=0&&black===engines[1-i]);
    const pair=pairs.get(layout)??[null,null];
    assert.equal(pair[i],null);
    const {outcome,reason}=g.result;
    assert.ok(!['time','forfeit'].includes(reason));
    assert.ok(['draw','red-win','black-win'].includes(outcome));
    pair[i]=outcome==='draw'?.5:Number(outcome===(i?'black-win':'red-win'));
    if(pair[i]===1)wins++;
    if(pair[i]===.5)draws++;
    pairs.set(layout,pair);
  }
  const keys=[...pairs.keys()].sort();
  assert.equal(keys.length,n/2);
  if(bySeed.has(seed))assert.deepEqual(bySeed.get(seed),keys);
  else {
    bySeed.set(seed,keys);
    for(const k of keys){assert.ok(!all.has(k));all.add(k);}
  }
  const scores=[...pairs.values()].map(([r,b])=>{
    assert.ok(r!==null&&b!==null);
    return (r+b)/2;
  });
  const m=(wins+draws/2)/n,k=scores.length;
  const ci=1.96*Math.sqrt(scores.reduce((a,x)=>a+(x-m)**2,0)/(k*(k-1)));
  assert.deepEqual([s.wins,s.draws,s.losses,s.score],[wins,draws,n-wins-draws,m]);
  assert.ok(Math.abs(s.approx95[0]-Math.max(0,m-ci))<1e-10);
  assert.ok(Math.abs(s.approx95[1]-Math.min(1,m+ci))<1e-10);
  const measured=[];
  if(measure)for(const [i,name] of engines.entries()){
    const u=s.usage[i],raw=lines('usage-'+name+'.jsonl');
    assert.equal(raw.length,n);
    assert.equal(u.decisions,s.timing[i].count);
    for(const key of ['decisions','evaluations','capped','revisits']){
      assert.equal(u[key],raw.reduce((a,r)=>a+r[key],0));
    }
    assert.equal(u.maxEvaluations,Math.max(...raw.map(r=>r.maxEvaluations)));
    if(cap){
      assert.equal(u.maxEvaluations,cap);
      assert.ok(u.capped>0&&u.capped<=u.decisions);
      assert.ok(u.evaluations<=cap*u.decisions);
    }
    measured.push([u.evaluations/u.decisions,u.revisits/u.decisions,100*u.capped/u.decisions].map(x=>x.toFixed(2)).join('/'));
  }
  total+=n;
  console.log(dir,[wins,draws,n-wins-draws].join('/'),pct(m),s.approx95.map(pct).join('–'),
    s.timing.map(t=>t.mean.toFixed(2)).join('/'),...measured);
}

for(const t of [25,50]){
  const seed=t===25?'self18-main':'self18-repeat',n=t===25?100:60;
  const prefix=t===25?'self18-core-':'self18-core-repeat-';
  check('compare-v9-v7-1797580807528-'+t,seed,['v9','v7'],n,t);
  for(const b of ['v7','v9'])check(prefix+b,seed,['v8',b],n,t);
}
for(const control of ['time','cap']){
  const cap=control==='cap'?256:0;
  for(const [kind,a,b] of [['prior','v8','v8uniform'],['sample','v8','v8sample'],
    ['alloc','v8delta','v8'],['alloc','v8delta','v8flat'],['alloc','v8','v8flat']]){
    check(['alloc',control,a,b].join('-'),['reveal',kind,control].join('-'),[a,b],120,cap?2000:25,cap,true);
  }
}
for(const control of ['time','cap']){
  const cap=control==='cap'?256:0, time=cap?2000:25;
  for(const mode of ['v8noexp','v8nofinal'])
    check(['prior-split',control,mode].join('-'),['prior-split',control].join('-'),['v8',mode],120,time,cap,true);
}
for(const time of [100,200])
  for(const b of ['v7','v9'])
    check(['main-long',time,b].join('-'),'main-long-paired',['v8',b],40,time);
check('main-confirm-50','main-confirm-50',['v8','v7'],200,50);
console.log(total,'games verified,',all.size,'distinct layouts in',bySeed.size,'seed groups');
