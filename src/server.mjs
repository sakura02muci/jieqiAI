import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Game, Position, randomLayout, sideName, displayMove, chineseName, DARK } from '../vendor/jieqi/standard/reference/src/index.js';
import { search, viewOf, modes } from './jep-ismcts.mjs';

import {Expert,installed} from './expert.mjs';
const available=installed()?[...modes,'expert','fish']:modes;
const assets = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']], ['/style.css',['style.css','text/css']]]);
const sessions = new Map();
const labels = {kill:'将死',trap:'困毙','perpetual-jiang':'长将','perpetual-chase':'长捉',repetition:'重复局面','move-limit':'达到自然限着','bare-generals':'仅剩将帅'};

function state(session) {
  const {game,human,id,mode,ms,stats} = session;
  const replay = new Game();
  const history = game.history.map(e=>{
    const code = game.codeFor(e,sideName(human));
    const victim = replay.position.board[e.to];
    const text = displayMove(replay.position,code,{lang:'zh'});
    const shown = replay.play(code);
    const capture = !victim ? '' : Math.abs(victim)!==DARK ? chineseName(victim)
      : shown.captured>0 ? chineseName(-e.side*shown.captured) : '暗子';
    return {code,from:e.from,to:e.to,text,capture,check:e.jiang};
  });
  const result = game.result && (game.result.outcome==='draw'?'和棋':game.result.outcome==='red-win'?'红方胜':'黑方胜')+' · '+(labels[game.result?.reason]??'');
  return {id,human,mode,ms,stats,history,turn:game.turn,result,board:[...game.position.board],
    legal:game.turn===human?game.legalDecisions():[],undo:game.history.some(e=>e.side===human)};
}
export async function action(data) {
  const now = Date.now();
  for (const [id,s] of sessions) if (!s.busy && now-s.active>7200000) sessions.delete(id);
  if (data.action==='new') {
    if (![1,-1].includes(data.human) || !available.includes(data.mode) || ![150,600,1800].includes(data.ms)) throw Error('设置不正确');
    const start=Position.start();
    start.setLayout(randomLayout(start));
    const id=randomUUID(),session={id,human:data.human,mode:data.mode,ms:data.ms,game:new Game(start),active:now,stats:null};
    if (sessions.size>=128) sessions.delete(sessions.keys().next().value);
    sessions.set(id,session);
    return state(session);
  }
  const s=sessions.get(data.id);
  if (!s) throw Error('棋局已过期，请重新开局');
  if (s.busy) throw Error('引擎正在思考');
  const {game,human}=s;
  s.active=now;
  if (data.action==='state') return state(s);
  if (data.ply!==game.history.length) throw Error('棋局已变化，请刷新页面');
  if (data.action==='undo') {
    const last=game.history.findLastIndex(e=>e.side===human);
    if (last<0) throw Error('暂无可撤回的走子');
    s.game=Game.fromMoves(game.start,game.history.slice(0,last).map(e=>e.code));
    s.stats=null;
  } else if (data.action==='move') {
    if (game.turn!==human || !game.legalDecisions().includes(data.move)) throw Error('无效走法');
    game.play(data.move);
  } else if (data.action==='think') {
    if (game.turn===human || game.result) throw Error('当前无需引擎走棋');
    s.busy=true;
    try {
      const view=viewOf(game,-human);
      const t=Date.now();
      let r;
      if(s.mode==='expert'||s.mode==='fish') {
        const adviser=new Expert();
        try {
          await adviser.open();
          r=await adviser.think(view,s.ms,{},s.mode==='fish');
        } finally { await adviser.close(); }
      } else r=await search(view,view.history.map(e=>e.code),{mode:s.mode,deadline:t+s.ms,simulations:100000});
      game.play(r.move);
      s.stats={ms:Date.now()-t,nodes:r.simulations,depth:r.depth,rounds:r.local?.rounds??0,algorithm:r.algorithm,changed:r.changed};
    } finally { s.busy=false; }
  } else throw Error('未知操作');
  return state(s);
}
export const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if (req.method==='GET' && req.url==='/modes') {
    res.setHeader('Content-Type','application/json; charset=utf-8');
    return res.end(JSON.stringify(available));
  }
  if (req.method==='GET' && assets.has(req.url)) {
    const [file,type]=assets.get(req.url);
    res.setHeader('Content-Type',type+'; charset=utf-8');
    return res.end(readFileSync(new URL('../web/'+file,import.meta.url)));
  }
  if (req.method!=='POST'||req.url!=='/game'||req.headers['content-type']!=='application/json'
      || (req.headers.origin && req.headers.origin!=='http://'+req.headers.host)) {
    res.writeHead(404);return res.end();
  }
  res.setHeader('Content-Type','application/json; charset=utf-8');
  try {
    let raw='';
    for await (const chunk of req) {
      raw+=chunk;
      if (raw.length>1024) throw Error('请求过长');
    }
    res.end(JSON.stringify(await action(JSON.parse(raw))));
  } catch (error) {
    res.statusCode=400;
    res.end(JSON.stringify({error:error.message}));
  }
});
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  server.listen(Number(process.env.PORT||8790),'127.0.0.1',()=>console.log('揭棋  http://127.0.0.1:'+server.address().port));
