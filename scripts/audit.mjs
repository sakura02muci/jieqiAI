// Post-game diagnostic. Never reads the referee layout. Find guaranteed
// one-ply wins by a revealed piece, and check how often each side took them.
import {readFileSync} from 'node:fs';
import {Game,Position,decisionCode,moveFrom,moveTo,sideName,DARK,hasLegalMove} from '../vendor/jieqi/standard/reference/src/index.js';

import {search,viewOf} from '../src/jep-ismcts.mjs';
const dirs=process.argv.slice(2);
const replay=dirs[0]==='--recheck-v5';
if(replay) dirs.shift();
const counts={};
for(const dir of dirs) {
  for(const line of readFileSync('output/'+dir+'/games.jgrl','utf8').trim().split('\n')){
    const {tags,moves}=JSON.parse(line);
    const game=new Game(Position.start());
    for(const code of moves) {
      const side=game.turn;
      const name=tags[sideName(side)];
      const row=counts[name]??={moves:0,opportunities:0,missed:0,checks:0,recaptured:0,examples:[]};
      row.moves++;
      const pos=game.position, b=pos.board;
      const wins=[];
      for(const m of game.legalMoves()){
        if(Math.abs(b[moveFrom(m)])===DARK) continue;
        const undo=pos.makeMove(m);
        if(!hasLegalMove(pos)) wins.push(decisionCode(m));
        pos.unmakeMove(undo);
      }
      const prev=game.history.at(-1);
      let solved;
      if(replay && name==='v5' && wins.length){
        const player=viewOf(game,side);
        const result=await search(player,player.history.map(e=>e.code),{mode:'v6',simulations:1,seed:73});
        solved=wins.includes(result.move);
        row.rechecked=(row.rechecked??0)+1;
        row.solved=(row.solved??0)+Number(solved);
      }
      const e=game.play(code);
      if(e.capture && e.to===prev?.to) row.recaptured++;
      if(e.jiang) row.checks++;
      if(wins.length) {
        row.opportunities++;
        if(game.result?.outcome!==sideName(side)+'-win') {
          row.missed++;
          if (solved) row.recovered=(row.recovered??0)+1;
          if(row.examples.length<3) row.examples.push({dir,round:tags.round,ply:e.index+1,played:code,wins});
        }
      }
    }
  }
}
console.log(JSON.stringify(counts,null,2));
