const $ = id => document.getElementById(id);
const coordinate = p => 'abcdefghi'[p%9]+Math.floor(p/9);
const color = side => side===1?'红方':'黑方';
let game, selected=null, busy=false;
const extraModes={
  v8:'v8 · 揭子期望搜索',v18:'v18 · 揭子期望与应手验证',v8flat:'v8flat · 按揭子概率分配',
  v7:'v7 · 启发式期望搜索',v9:'v9 · 隐藏状态信息集搜索',v10:'v10 · 神经估值与局部 MCCFR',
  v6:'v6 · 战术混合搜索',v6plain:'v6 · 关闭局部求解',v6always:'v6 · 常开局部求解',
  v6eval:'v6 · 估值实验',v6mate:'v6 · 一步胜实验',
  fish:'Jieqifish · 原版引擎',expert:'Jieqifish · 联合实验',
};
const versions=await fetch('/modes').then(r=>r.ok?r.json():[]).catch(()=>[]);
for(const [mode,label] of Object.entries(extraModes).reverse()){
  if(versions.includes(mode)) $('mode').prepend(new Option(label,mode));
}
if(versions.includes('v8')) $('mode').value='v8';else if(versions.includes('v10')) $('mode').value='v10';else if(versions.includes('v6')) $('mode').value='v6';

function describe(stats) {
  if (!stats) return '暗子首次移动后揭晓，棋背小字提示首步走法。';
  if (stats.algorithm==='reply-check') return '揭子期望与应手验证 · 深度 '+stats.depth+' · '+stats.nodes+' 节点';
  if (stats.algorithm==='immediate') return '发现一步取胜的走法';
  if (stats.algorithm==='prior') return '按战术评估选着';
  if(['expert','fish'].includes(stats.algorithm)) return 'Jieqifish · 深度 '+stats.depth+(stats.changed?' · 联合调整':'');
  if(['belief','focus','chance','ismcts-puct'].includes(stats.algorithm)) return '深度 '+stats.depth+' · '+stats.nodes.toLocaleString()+' 次搜索'+(stats.rounds?' · 局部 '+stats.rounds+' 轮':'');
  const method=stats.algorithm==='alpha-beta'?'明子搜索':stats.algorithm==='ismcts'?'信息集搜索':'搜索';
  return method+'计数 '+stats.nodes.toLocaleString()+
    (stats.rounds?' · 局部迭代 '+stats.rounds+' 轮'+(stats.changed?'，已调整首选着':''):'');
}
const choices = () => selected===null?[]:game.legal.filter(m=>m.startsWith(coordinate(selected)));
const buttons=[];
for (let i=0;i<90;i++) {
  const b=document.createElement('button');
  b.className='cell';
  b.onclick=()=>select(+b.dataset.point);
  $('cells').append(b);
  buttons.push(b);
}
for (const y of [250,350,650,750]) for(const x of (y===250||y===750?[150,750]:[50,250,450,650,850])) {
  for(const dx of [-1,1]) for(const dy of [-1,1]) {
    if (x+dx*20<50||x+dx*20>850) continue;
    $('marks').innerHTML+='<path d="M'+(x+dx*22)+' '+(y+dy*8)+'h'+(-dx*14)+'v'+(dy*14)+'"/>';
  }
}
function render(){
  const {board,human,turn,history,stats,result,mode,ms}=game;
  const last=history.at(-1);
  const targets=choices().map(m=>m.slice(2));
  const thinking=!result && turn!==human;
  for(let i=0;i<90;i++) {
    const x=i%9,y=Math.floor(i/9),p=human===1?(9-y)*9+x:y*9+8-x;
    const b=buttons[i],v=board[p],dark=Math.abs(v)===8;
    const role=Math.min(y,9-y);
    const name=dark?(role===0?(v>0?'车马相仕帅仕相马车':'车马象士将士象马车')[x]:role===2?'炮':v>0?'兵':'卒')
      :(v>0?' 帅仕相马车炮兵':' 将士象马车炮卒')[Math.abs(v)];
    b.dataset.point=p;
    b.className='cell'+(v>0?' red':'')+(dark?' dark':'')+(selected===p?' selected':'')
      +(targets.includes(coordinate(p))?' legal':'')+([last?.from,last?.to].includes(p)?' last':'');
    b.innerHTML=v?'<span>'+name+'</span>':'';
    b.setAttribute('aria-label',coordinate(p)+(v?' '+color(Math.sign(v))+(dark?'暗':'')+name:''));
  }
  $('ai').textContent='电脑 · '+color(-human);
  $('you').textContent='我 · '+color(human);
  $('you').className=human===1?'red':'';
  $('ai').className=human===-1?'red':'';
  $('budget').textContent='每步 '+ms/1000+' 秒';
  $('hint').textContent=result?'对局结束':thinking?'等待电脑落子':selected===null?'请选择你的棋子':'可走 '+targets.length+' 处 · 再点原位取消';
  $('status').textContent=result||(thinking?'电脑思考中…':last?.check?'被将军，请应将':'轮到你了');
  $('turn').textContent='第 '+(Math.floor(history.length/2)+1)+' 回合';
  $('new').disabled=busy;
  $('undo').disabled=busy||!game.undo;
  $('save').disabled=!history.length;
  $('model').textContent=[...$('mode').options].find(o=>o.value===mode).text;
  $('elapsed').textContent=stats?stats.ms+' ms':'等待走子';
  $('stats').textContent=describe(stats);
  $('taken').textContent=history.filter(e=>e.code.includes(':')&&e.capture!=='暗子').map(e=>e.capture).join(' · ')||'暂无';
  $('log').replaceChildren();
  if (!history.length) $('log').innerHTML='<li class="empty">红方先行，落子后显示棋谱</li>';
  history.forEach((e,i)=>{
    const li=document.createElement('li');
    const label=(i%2?'黑':'红')+'　'+e.text+(e.capture?'　吃'+e.capture:'')+(e.check?'　将军':'');
    li.textContent=String(Math.floor(i/2)+1).padStart(2,'0')+'　'+label;
    if(!(i%2)) li.className='red';
    $('log').append(li);
  });
  $('log').scrollTop=$('log').scrollHeight;
}
function select(p) {
  if (busy||game.result||game.turn!==game.human) return;
  const move=choices().find(m=>m.slice(2)===coordinate(p));
  if (move) return run('move',{move});
  selected=p!==selected && game.board[p]*game.human>0?p:null;
  render();
}
async function request(action,params) {
  const reply=await fetch('/game',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id:game?.id,ply:game?.history.length,action,...params})});
  const data=await reply.json();
  if(!reply.ok) throw Error(data.error);
  game=data;
  sessionStorage.jieqi=game.id;
}
async function run(action,params={}) {
  if(busy) return;
  busy=true;
  selected=null;
  let problem;
  try {
    await request(action,params);
    render();
    if(!game.result && game.turn!==game.human) await request('think');
  } catch(err) {
    if(action==='state' && !game && err.message.includes('过期')) {
      busy=false;return fresh();
    }
    problem=err.message;
  } finally {
    busy=false;
    if(game) render();
    if(problem) $('status').textContent=problem;
  }
}
function fresh(){return run('new',{human:+$('side').value,mode:$('mode').value,ms:+$('ms').value})}
$('new').onclick=()=>{
  if(game){$('mode').value=game.mode;$('side').value=game.human;$('ms').value=game.ms}
  $('setup').showModal();
};
$('options').onsubmit=e=>{e.preventDefault();$('setup').close();fresh()};
$('cancel').onclick=()=>$('setup').close();
$('undo').onclick=()=>run('undo');
$('rules').onclick=()=>$('help').showModal();
$('close').onclick=()=>$('help').close();
$('save').onclick=()=>{
  const a=document.createElement('a');
  const record={view:color(game.human),mode:game.mode,ms:game.ms,moves:game.history,result:game.result};
  a.href=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));
  a.download='揭棋-'+game.mode+'-'+Date.now()+'.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
if(sessionStorage.jieqi) run('state',{id:sessionStorage.jieqi});else fresh();
