import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Match } from '../vendor/jieqi/arena/arbiter.js';
import { modes } from './jep-ismcts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = resolve(root,'vendor/jieqi');
const args = process.argv.slice(2);
function opt(k,fallback) {
  const index=args.indexOf('--'+k);
  if(index<0) return fallback;
  if(!args[index+1]) throw new Error('missing value for '+k);
  return args[index+1];
}
const games=+opt('games',4), timeMs=+opt('time',40), concurrency=+opt('jobs',2), maxMoves=+opt('max-moves',260);
if (![games,timeMs,concurrency,maxMoves].every(n=>Number.isSafeInteger(n)&&n>0) || games%2 || maxMoves<2 || concurrency>64)
  throw new Error('Use positive integers and an even game count.');
const graceMs=+opt('grace',1000);
if(!Number.isSafeInteger(graceMs)||graceMs<0||graceMs>600000) throw Error('invalid grace period');
const seed=opt('seed','course-1216'), id=opt('output','output/run-'+Date.now());
const evalCap=+opt('eval-cap',0);
if(args.includes('--eval-cap')&&(!Number.isSafeInteger(evalCap)||evalCap<1||
    args.includes('--clock')||!['a','b'].every(k=>['v8','v8flat','v8delta','v8uniform','v8noexp','v8nofinal','v8sample'].includes(opt(k,'')))))
  throw Error('Use a positive evaluation limit and two v8 search variants in time mode.');
const dir=resolve(root,id);
const nets = {
  jieqifish:['jnn','afe73992685888515c6b7c1f66d03225ddb8ae417b0c6cdc201cb132d0f2f722'],
  jieqizero:['jzn','869a995d9ee38b1753f8a6b76267f7d318d43fd6e7777609dbf263b424a7c347']
};
function engine(name) {
  let spec;
  const variant=['fish-off','fish-sham','fish-v11','fish-v14','fish-v17','fish-v17-sham'].includes(name);
  const base=variant?'jieqifish':name;
  if (modes.includes(name)||name==='expert') spec={command:process.execPath,args:[resolve(root,'src/jep-ismcts.mjs'),name],cwd:root,env:{...process.env,JIEQI_EVAL_CAP:evalCap?String(evalCap):'',JIEQI_STATS:resolve(dir,'usage-'+name+'.jsonl')}};
  else if (name==='baseline') spec={command:process.execPath,args:[resolve(vendor,'standard/reference/engine/baseline.js')],cwd:vendor};
  else if (Object.hasOwn(nets,base)) {
    const [ext,digest]=nets[base], model=resolve(root,'external',base+'.'+ext);
    if (createHash('sha256').update(readFileSync(model)).digest('hex')!==digest) throw new Error('invalid model');
    const command=resolve(root,'external',(variant?'fish-belief':name)+(process.platform==='win32'?'.exe':''));
    if(!existsSync(command)) throw new Error('missing '+command);
    spec={command,args:[],cwd:resolve(root,'external'),env:{...process.env,JIEQI_NET:model,...(variant?{BELIEF_MODE:name.slice(5),...(name==='fish-off'?{}:{BELIEF_TRACE:resolve(dir,name+'.jsonl')})}:{})}};
  } else throw new Error('unknown engine '+name);
  return {name,id:name,spec,options:Object.hasOwn(nets,base)?{threads:1,move_overhead_ms:2,hash_mb:32}:{}};
}
const limits=args.includes('--clock')?{kind:'clock',baseMs:+opt('clock',1000),incMs:+opt('inc',0)}:{kind:'time',timeMs};
if(limits.kind==='clock'&&(!Number.isSafeInteger(limits.baseMs)||limits.baseMs<100||limits.baseMs>36000000||
    !Number.isSafeInteger(limits.incMs)||limits.incMs<0||limits.incMs>3600000||args.includes('--time')))
  throw Error('use --clock <base ms> --inc <increment ms> without --time');
const engines=[engine(opt('a','v5')),engine(opt('b','v2'))];
if(existsSync(dir)) throw new Error('choose a new output directory');
mkdirSync(dir,{recursive:true});
const match=new Match({engines,games,concurrency,graceMs,openings:'paired',seed,rules:'jieqi',
  limits,maxMoves},{dir,id});
const timing={A:[],B:[]};
match.on('move',({move})=>timing[move.engine].push(move.timeMs));
await match.start();
const r=match.results;
const pairs=new Map();
for (const g of r) pairs.set(g.pair,(pairs.get(g.pair)??0)+g.scoreA/2);
const scores=[...pairs.values()],n=scores.length;
const mean=scores.reduce((a,b)=>a+b,0)/n;
const se=Math.sqrt(scores.reduce((a,b)=>a+(b-mean)**2,0)/(n*(n-1)));
const summary={...(evalCap?{evalCap}:{}),engines:engines.map(e=>e.name),games:r.length,seed,...(limits.kind==='clock'?{clock:limits}:{timeMs}),maxMoves,graceMs,
  wins:r.filter(g=>g.winner==='A').length,draws:r.filter(g=>!g.winner).length,losses:r.filter(g=>g.winner==='B').length,
  pairs:n,score:mean,approx95:n>=20?[Math.max(0,mean-1.96*se),Math.min(1,mean+1.96*se)]:null,
  reasons:r.reduce((a,g)=>{a[g.reason]=(a[g.reason]??0)+1;return a},{}),
  verified:r.filter(g=>g.verified).length,error:match.error,errors:r.filter(g=>g.errors?.length).slice(0,2),
  timing:Object.values(timing).map(t=>{t.sort((a,b)=>a-b);return {count:t.length,mean:t.reduce((a,b)=>a+b,0)/t.length,p95:t[Math.floor(.95*t.length)]}})};
summary.usage=engines.map(({name})=>{
  const file=resolve(dir,'usage-'+name+'.jsonl');
  if(!existsSync(file)) return null;
  const rows=readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const metrics=name.startsWith('v8')?{
    evaluations:rows.reduce((n,r)=>n+r.evaluations,0),
    revisits:rows.reduce((n,r)=>n+r.revisits,0),
    capped:rows.reduce((n,r)=>n+r.capped,0),
    maxEvaluations:Math.max(...rows.map(r=>r.maxEvaluations)),
  }:{};
  return {...metrics,name,reports:rows.length,maxRSSKiB:Math.max(...rows.map(r=>r.rssKiB)),
    ...Object.fromEntries(['decisions','rounds','localMoves','alphaBeta','immediate','prior','changed'].map(k=>[k,rows.reduce((a,r)=>a+r[k],0)]))};
});
for (const [index,{name}] of engines.entries()) {
  if(name==='fish-off') continue;
  const file=resolve(dir,name+'.jsonl');
  if (!existsSync(file)) continue;
  const rows=readFileSync(file,'utf8').trim().split('\n').map(x=>JSON.parse(x));
  if(rows.length!==summary.timing[index].count) throw Error('incomplete trace');
  if(name==='fish-v14'){
    (summary.belief??={})[name]={moves:rows.length,eligible:rows.filter(r=>r.eligible).length,
      stop:rows.filter(r=>r.stop===true).length,extend:rows.filter(r=>r.stop===false).length};
    continue;
  }
  const complete=rows.filter(r=>r.complete);
  (summary.belief??={})[name]={moves:rows.length,eligible:rows.filter(r=>r.eligible).length,
    attempted:rows.filter(r=>r.attempted).length,complete:complete.length,
    positive:complete.filter(r=>Math.max(...r.gain)>1e-9).length,
    maxGain:Math.max(0,...complete.flatMap(r=>r.gain)),changed:rows.filter(r=>r.pick!==r.base).length};
}
console.log(JSON.stringify(summary));
writeFileSync(resolve(dir,'summary.json'),JSON.stringify(summary,null,2)+'\n');
if(match.error || r.length!==games || summary.verified!==games || summary.errors.length || summary.reasons.forfeit || summary.reasons.time) process.exitCode=1;
