'use strict';
const $=s=>document.querySelector(s), app=$('#app'), connection=$('#connection');
const hash=location.hash.slice(1);
const role=hash.startsWith('screen=')||hash==='screen'?'screen':
 hash.startsWith('host=')||hash==='admin'?'host':'player';
for(const [prefix, storage, view] of [['host','champ-host','admin'],['screen','champ-screen','screen'],['invite','champ-invite','play']]){
 if(hash.startsWith(prefix+'=')){
  sessionStorage.setItem(storage,hash.slice(prefix.length+1));
  history.replaceState(null,'',location.pathname+'#'+view);
 }
}
const hostToken=sessionStorage.getItem('champ-host')||'';
const screenToken=sessionStorage.getItem('champ-screen')||'';
const inviteToken=sessionStorage.getItem('champ-invite')||'';
window.addEventListener('hashchange',()=>{
 if(/^(host|screen|invite)=/.test(location.hash.slice(1)))location.reload();
});
if(role==='screen') document.body.classList.add('screen');
let playerToken=localStorage.getItem('champ-player')||'', state=null, lastSignature='', busy=false, selected=new Set(), started=null, measured=null, key='', toastTimer, pollBusy=false, audioFile=null, renderKey='', blocked=false, qrFor='', qrImage='';
let photoFor='', photoBlob='';
let youtubeKey='', localClip=null;
let countdownEnd=null;
let pairPick=[];
let reaction=null;
let pressedAt=null;
let tap=null;
const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:2});
const phases={lobby:'참가자 입장',round_intro:'라운드 안내',ready:'문제 준비',open:'답변 접수 중',reveal:'정답 공개',finished:'경기 종료'};
const labels={price:'가격 추리',music:'음악',memory:'기억력',stopwatch:'시간 감각',unique:'심리전',auction:'전략',drama:'드라마 초성',person:'인물',reaction:'반응속도',tap:'연타'};
const roundRules={
 price:['상품 사진과 이름을 보고 판매가를 원 단위로 입력하세요.','문제마다 오차가 작은 순서로 1위 3점, 2위 2점, 3위 1점을 받습니다.'],
 music:['같은 지점부터 1초, 2초, 5초씩 차례로 듣습니다. 매번 답변 기회가 있습니다.','처음 맞힌 단계에 따라 1차 3점, 2차 2점, 3차 1점입니다. 한 번 맞히면 그 문제는 끝입니다.'],
 memory:['목록을 20초 동안 기억한 뒤, 사라지면 본 물건을 고르세요.','맞힌 개수에서 틀린 개수를 뺀 값이 높은 순서로 3위까지 점수를 받습니다. 0 이하면 점수를 받지 못합니다.'],
 stopwatch:['시작을 누르고 화면을 보지 않은 채 목표 시간에 정지를 누르세요.','목표 시간과의 오차가 작은 순서로 3위까지 점수를 받습니다. 목표 시간이 길수록 1위 배점이 높습니다.'],
 unique:['1~30 중 다른 사람과 겹치지 않을 것 같은 작은 숫자 하나를 고르세요.','겹치지 않은 숫자만 골라 작은 순서로 3점, 2점, 1점을 줍니다. 중복된 숫자는 탈락입니다.'],
 auction:['100 입찰 포인트로 시작합니다. 낸 입찰액은 낙찰 여부와 관계없이 모두 차감됩니다.','가장 높게 입찰한 사람이 문제 점수를 받습니다. 0 포인트 입찰은 낙찰되지 않습니다.'],
 drama:['초성이 나오면 20초 안에 드라마 제목을 적으세요. 10초가 지나면 가운데 글자 하나를 힌트로 공개합니다. 띄어쓰기는 자유입니다.','힌트가 나오기 전에 맞히면 3점, 나온 뒤에 맞히면 2점을 받습니다.'],
 reaction:['각자 시작을 누른 뒤, 빨간색이 초록색으로 바뀌는 즉시 누르세요. 초록색 전에 누르면 해당 시도는 0점입니다.','매 시도에서 반응이 빠른 순으로 1위 5점, 2위 3점, 3위 1점을 받습니다.'],
 tap:['각자 시작을 누르면 3, 2, 1 다음에 바로 시작합니다. 시간이 끝날 때까지 화면 아무 곳이나 최대한 많이 터치하세요. 여러 손가락을 써도 되고, 끝나면 자동으로 제출됩니다.','터치 수가 많은 순서로 3위까지 점수를 받습니다. 시간이 길수록 1위 배점이 높습니다.'],
 person:['60초 동안 각자 사진 속 인물 이름을 적으세요. 제출하거나 패스하면 다음 사진으로 넘어갑니다.','정답 +1점, 오답 −1점입니다. 패스는 3번까지 가능하며 점수는 0점입니다.']
};
function toast(msg){const t=$('#toast');t.textContent=msg;t.style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.style.display='none',3000);}
function accessHeaders(){
 return role==='host'?{'X-Host':hostToken}:role==='screen'?{'X-Screen':screenToken}:
  {'X-Player':playerToken,'X-Invite':inviteToken};
}
async function api(path,data){
 const headers=accessHeaders();
 if(data!==undefined)headers['Content-Type']='application/json';
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),5000);
 let response, body;
 try{
  response=await fetch(path,{headers,method:data===undefined?'GET':'POST',body:data===undefined?undefined:JSON.stringify(data),cache:'no-store',signal:controller.signal});
  body=await response.json();
 }catch{
  throw Error('서버 연결을 확인하고 다시 시도해 주세요.');
 }finally{
  clearTimeout(timeout);
 }
 if(!response.ok)throw Object.assign(Error(body.error||'요청 실패'),{status:response.status});
 return body;
}
function clearPlayerToken(){
 if(localStorage.getItem('champ-player')===playerToken)localStorage.removeItem('champ-player');
 playerToken='';
}
async function poll(){
 if(pollBusy||blocked)return;
 pollBusy=true;
 const requestedToken=playerToken;
 try{
  const s=await api('/api/state');
  if(role==='player'&&requestedToken!==playerToken)return;
  if(s.key!==key||s.phase!=='open')resetReaction();
  if(tap&&(s.key!==tap.key||s.phase!=='open'))stopTap('접수가 마감되었습니다.');
  if(s.key!==key||s.phase==='lobby'){
   key=s.key||'';selected.clear();started=null;measured=null;
   if(s.mode!=='music'||s.r!==state?.r||s.q!==state?.q)audioFile=null;
  }
  if(role==='player'&&playerToken&&s.access==='invite'){
   clearPlayerToken();
   toast('입장이 승인되지 않았거나 참가 권한이 종료되었습니다.');
  }
  const reportedEnd=typeof s.answerTimeLeftMs==='number'?performance.now()+s.answerTimeLeftMs:null;
  countdownEnd=reportedEnd===null||countdownEnd===null||state?.key!==s.key?reportedEnd:Math.min(countdownEnd,reportedEnd);
  state=s;
  connection.textContent='';
  if(s.title)document.title=s.title;
  const sig=JSON.stringify([s.mode==='person'?null:s.version,s.phase,s.key,s.board,s.me,s.pending,s.inviteUrl,s.access,s.name,s.person,s.title,s.subtitle,s.prizes,s.coupleMode,s.couples,role]);
  if(sig!==lastSignature&&!typing(s)&&!pressing()){lastSignature=sig;render();}
  paintClue(s);
  paintCountdown();
  updateMusicPlayer(s);
  if(role==='host'&&s.phase==='lobby')loadQr(s.inviteUrl);
  loadPhoto(s.result?.image??s.person?.me?.image??s.question?.image);
 }catch(e){
  if(e.status===403){
   if(role==='player'&&requestedToken!==playerToken)return;
   if(role==='player'&&playerToken)clearPlayerToken();
   if(tap)stopTap('게임이 초기화되었습니다.');
   state=null;
   countdownEnd=null;
   loadPhoto();
   updateMusicPlayer();
   blocked=true;
   connection.textContent='';
   const message=role==='host'?'유효한 진행자 주소로 다시 접속하세요.':
    role==='screen'?'진행자 화면에서 공용 화면을 다시 열어 주세요.':'진행자에게 받은 초대 QR을 스캔해 주세요.';
   app.innerHTML=`<section class="panel join center"><h2>접속 권한이 필요합니다</h2><p class="muted">${message}</p></section>`;
  }else if(!connection.textContent){
   connection.textContent='서버 연결이 끊겼습니다. 다시 연결하는 중입니다.';
  }
 }finally{pollBusy=false;}
}
function timeLeft(){
 return countdownEnd===null?null:Math.max(0,countdownEnd-performance.now());
}
function paintCountdown(){
 const remaining=timeLeft();
 if(remaining===null)return;
 const clock=$('#answer-countdown');
 if(!clock)return;
 const seconds=Math.ceil(remaining/1000);
 const text=seconds?`남은 시간 ${seconds}초`:'시간 종료';
 if(clock.textContent!==text)clock.textContent=text;
 clock.dataset.urgent=String(seconds<=3);
 if(seconds===0){
  for(const field of app.querySelectorAll('#answerform input, #answerform button')){
   field.disabled=true;
  }
 }
}
// 입력 중에 화면을 다시 그리면 조합 중인 한글이 끊기므로, 같은 문제에 답을 쓰는 동안에는 미룬다.
function typing(s){
 return s.phase==='open'&&s.answerTimeLeftMs!==0&&s.key===renderKey&&!!s.me&&!s.me.submitted&&document.activeElement?.id==='answer';
}
// 손가락이 버튼에 닿아 있는 사이에 화면을 다시 그리면 그 누름이 사라지므로, 뗄 때까지 미룬다.
function pressing(){return pressedAt!==null&&performance.now()-pressedAt<1000;}
function promptHtml(q){
 if(!q.clue)return E(q.prompt);
 const {index,letter}=q.clue;
 const text=Array.from(q.prompt);
 return `${E(text.slice(0,index).join(''))}<mark class="clue">${E(letter)}</mark>${E(text.slice(index+1).join(''))}`;
}
function paintClue(s){
 const title=$('#question-prompt');
 if(!title||s.key!==renderKey||!s.question?.clue||title.querySelector('.clue'))return;
 title.innerHTML=promptHtml(s.question);
 $('#clue-note').hidden=false;
}
function countdown(s){return s.answerTimeLeftMs!==undefined?'<div id="answer-countdown" role="timer"></div>':'';}
function header(s){return `<div class="top"><div class="brand">우리집 송년회</div><span class="pill">${role==='host'?'진행자':role==='screen'?'공용 화면':E(s.me?.name||'참가자')} · ${s.practice?'연습게임 · ':''}${E(phases[s.phase])}</span></div>`;}
const prizeLabels=['01 / WINNER','02 / RUNNER-UP','03 / THIRD'];
function prizes(s){
 if(!s.prizes.length)return '';
 return `<div class="prizes" style="grid-template-columns:repeat(${s.prizes.length},1fr)">${s.prizes.map((name,i)=>`<div class="prize"><small>${prizeLabels[i]}</small><strong>${E(name)}</strong></div>`).join('')}</div>`;
}
function tagline(s){return s.subtitle?`<p class="tagline">${E(s.subtitle)}</p>`:'';}
function hero(s){return `<div class="hero"><div class="eyebrow">THE FINAL SHOWDOWN</div><h1>${E(s.title)}</h1>${tagline(s)}<div class="sub">${s.rounds.length}가지 종목 · ${s.coupleMode?'부부 대항전':'개인전'} · 최종 우승${s.coupleMode?' 부부':'자'}를 가려라</div></div>${prizes(s)}`;}
function rankedBoard(players){
 const ordered=[...players].sort((a,b)=>b.total-a.total);
 let leader=Infinity, rank=0;
 return ordered.map((player,index)=>{
  if(Math.abs(player.total-leader)>=1e-8){leader=player.total;rank=index+1;}
  return {...player,rank};
 });
}
function partnerOf(s,name){
 const couple=s.couples.find(c=>c.members.some(m=>m.name===name));
 return couple?.members.find(m=>m.name!==name).name;
}
function extras(s){return s.board.filter(p=>partnerOf(s,p.name)===undefined);}
function coupleBoard(s){
 const active=s.phase!=='finished';
 const submitted=p=>s.phase==='open'&&p.submitted?'<span class="chip ok">제출</span>':'';
 const rows=rankedBoard(s.couples).map(c=>`
  <div class="score-row" data-rank-player="${E(c.id)}" data-rank-place="${c.rank}">
   <div class="rank-position">
    <span class="rank top${c.rank}">${String(c.rank).padStart(2,'0')}</span>
    <span class="rank-shift" hidden></span>
   </div>
   <div class="name">${E(c.name)}
    <div class="couple-members">${c.members.map(m=>`<span>${E(m.name)} ${fmt(m.total)}점${submitted(m)}</span>`).join('')}</div>
   </div>
   <div class="score-value"><span class="num">${fmt(c.total)}<span class="small">점</span></span></div>
  </div>`).join('');
 const others=extras(s);
 return `<section class="panel"><h2>${active?'실시간 부부 순위':'부부 최종 점수'} <span class="small">${s.couples.length}쌍</span></h2>
  <div class="score-list" data-rank-round="${active?s.r:''}" data-reveal-key="${s.phase==='reveal'?E(s.key):''}">${rows}</div>
  ${others.length?`<div class="couple-extras"><span class="small">번외 · 부부 순위 제외</span>${others.map(p=>`<span>${E(p.name)} ${fmt(p.total)}점${submitted(p)}</span>`).join('')}</div>`:''}
  ${active?'<div class="small" style="margin-top:12px">정답을 공개하면 두 사람의 점수를 더한 순위가 바로 바뀝니다.</div>':''}
 </section>`;
}
function coupleChip(s,name){
 const partner=partnerOf(s,name);
 return partner===undefined?'<span class="chip">번외</span>':`<span class="chip ok">${E(partner)}님과 한 팀</span>`;
}
function board(s){
 if(s.coupleMode&&s.phase!=='lobby')return coupleBoard(s);
 return playerBoard(s);
}
function playerBoard(s){
 const active=s.r>=0&&s.phase!=='finished';
 const title=s.phase==='lobby'?'참가자':s.phase==='finished'?(s.coupleMode?'개인 순위':'최종 점수'):'실시간 순위';
 const rows=rankedBoard(s.board).map(p=>`
  <div class="score-row" data-rank-player="${E(p.name)}" data-rank-place="${p.rank}">
   <div class="rank-position">
    <span class="rank top${p.rank}">${String(p.rank).padStart(2,'0')}</span>
    <span class="rank-shift" hidden></span>
   </div>
   <div class="name">${E(p.name)}
    ${s.phase==='open'&&p.submitted?'<span class="chip ok">제출</span>':''}
    ${s.coupleMode&&s.phase==='lobby'?coupleChip(s,p.name):''}
    ${s.phase==='lobby'&&role==='host'?`<button class="danger remove" data-name="${E(p.name)}" style="padding:3px 8px;min-height:28px;font-size:11px">제거</button>`:''}
   </div>
   <div class="score-value">
    <span class="num">${fmt(p.total)}<span class="small">점</span></span>
   </div>
  </div>`).join('');
 return `<section class="panel"><h2>${title} <span class="small">${s.board.length}/12명</span></h2>
  <div class="score-list" data-rank-round="${active?s.r:''}" data-reveal-key="${s.phase==='reveal'?E(s.key):''}">
   ${rows||'<p class="muted">아직 참가자가 없습니다.</p>'}
  </div>
  ${active?'<div class="small" style="margin-top:12px">정답을 공개하면 총점과 순위가 바로 바뀝니다.</div>':''}
 </section>`;
}
function captureRanks(s){
 const list=$('.score-list');
 if(s.phase!=='reveal'||list?.dataset.rankRound!==String(s.r))return null;
 return {
  newReveal:list.dataset.revealKey!==s.key,
  rows:new Map([...list.querySelectorAll('.score-row')].map(row=>[
   row.dataset.rankPlayer,{rank:Number(row.dataset.rankPlace),top:row.offsetTop,change:Number(row.dataset.rankChange||0)}
  ]))
 };
}
function showRankMovement(previous){
 if(!previous)return;
 const motion=previous.newReveal&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const rows=[...app.querySelectorAll('.score-list .score-row')];
 const movements=rows.map(row=>{
  const old=previous.rows.get(row.dataset.rankPlayer);
  if(!old)return null;
  return {row,offset:old.top-row.offsetTop,change:previous.newReveal?old.rank-Number(row.dataset.rankPlace):old.change};
 }).filter(Boolean);
 for(const {row,offset,change} of movements){
  if(change){
   const badge=row.querySelector('.rank-shift');
   const up=change>0;
   row.dataset.rankChange=change;
   row.dataset.rankDirection=up?'up':'down';
   badge.textContent=`${up?'▲':'▼'}${Math.abs(change)}`;
   badge.setAttribute('aria-label',`${Math.abs(change)}계단 ${up?'상승':'하락'}`);
   badge.hidden=false;
   if(motion&&badge.animate){
    badge.animate([{transform:'scale(.5)'},{transform:'scale(1.22)',offset:.66},{transform:'scale(1)'}],
     {duration:430,delay:Math.abs(offset)>1?350:70,easing:'ease-out',fill:'backwards'});
   }
  }
  if(motion&&Math.abs(offset)>1&&row.animate){
   const zIndex=change>0?3:2;
   row.animate([{transform:`translateY(${offset}px)`,zIndex},{transform:'translateY(0)',zIndex}],
    {duration:780,easing:'cubic-bezier(.22,.72,.34,1.14)'});
  }
 }
}
function qr(s){return `<section class="panel center"><h2>초대 QR</h2><img id="invite-qr" class="qr" alt="참가 초대 QR 코드"${qrImage&&qrFor===s.inviteUrl?` src="${E(qrImage)}"`:' hidden'}><p class="small">참가자가 QR을 스캔하면 아래에 승인 요청이 표시됩니다.</p><button class="secondary" id="copyurl">초대 주소 복사</button></section>`;}
async function loadQr(inviteUrl){
 if(qrFor===inviteUrl)return;
 if(qrImage)URL.revokeObjectURL(qrImage);
 qrFor=inviteUrl;
 qrImage='';
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),5000);
 try{
  const response=await fetch('/qr.svg',{headers:{'X-Host':hostToken},cache:'no-store',signal:controller.signal});
  if(!response.ok)return;
  const blob=await response.blob();
  if(qrFor!==inviteUrl)return;
  qrImage=URL.createObjectURL(blob);
  const image=$('#invite-qr');
  if(image){image.src=qrImage;image.hidden=false;}
 }catch{
  if(qrFor===inviteUrl)qrFor='';
 }finally{
  clearTimeout(timeout);
 }
}
function entry(s){
 if(s.access==='pending')return `<section class="panel join center"><h2>진행자 승인 대기 중</h2><div class="big">${E(s.name)}</div><p class="muted">승인되면 자동으로 대기실에 입장합니다.</p></section>`;
 if(s.phase!=='lobby')return '<section class="panel join center"><h2>신규 입장이 마감되었습니다</h2><p class="muted">진행자에게 문의하세요.</p></section>';
 return `<section class="panel join"><h2>${E(s.title)}</h2>${tagline(s)}<form id="joinform"><label class="field" for="nickname">닉네임</label><input id="nickname" name="nickname" maxlength="16" required autocomplete="off"><button class="full" type="submit">입장 요청</button></form></section>`;
}
function requests(s){
 return `<section class="panel"><h2>입장 요청 <span class="small">${s.pending.length}명</span></h2>${s.pending.length?s.pending.map(p=>`<div class="notice"><div class="name">${E(p.name)}</div><div class="actions"><button data-action="approve" data-request="${E(p.id)}" ${s.board.length>=12?'disabled':''}>승인</button><button class="danger" data-action="reject" data-request="${E(p.id)}">거절</button></div></div>`).join(''):'<p class="muted">대기 중인 입장 요청이 없습니다.</p>'}</section>`;
}
function rounds(s){return `<div class="round">${s.rounds.map((r,i)=>`<span class="${i===s.r?'active':i<s.r?'done':''}">${i+1} · ${E(r.title)}</span>`).join('')}</div>`;}
async function loadPhoto(path){
 if(!path?.startsWith('/images/'))path='';
 if(path===photoFor)return;
 if(photoBlob)URL.revokeObjectURL(photoBlob);
 photoFor=path;
 photoBlob='';
 if(!path)return;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),5000);
 try{
  const response=await fetch(path,{headers:accessHeaders(),signal:controller.signal});
  if(!response.ok)return;
  const blob=await response.blob();
  if(photoFor!==path)return;
  photoBlob=URL.createObjectURL(blob);
  const photo=$('#question-photo');
  if(photo){photo.src=photoBlob;photo.hidden=false;}
 }catch{
  if(photoFor===path)photoFor='';
 }finally{
  clearTimeout(timeout);
 }
}
function questionPhoto(q){
 if(!q.image)return '';
 const src=q.image.startsWith('/images/')?(q.image===photoFor?photoBlob:''):q.image;
 return `<img id="question-photo" class="question-photo" alt="${E(q.prompt)}"${src?` src="${E(src)}"`:' hidden'} referrerpolicy="no-referrer">`;
}
function youtubeUrl(clip, embed){
 const url=new URL(embed?'https://www.youtube.com/embed/'+clip.id:'https://www.youtube.com/watch');
 if(embed){
  url.search=new URLSearchParams({start:clip.start,end:clip.end,autoplay:1,playsinline:1});
 }else{
  url.search=new URLSearchParams({v:clip.id,t:clip.start});
 }
 return url.href;
}
function updateMusicPlayer(s){
 if(role!=='host')return;
 const clip=s?.hostClip;
 const nextKey=clip?`${s.key}:${clip.id}:${clip.start}`:'';
 if(nextKey!==youtubeKey){
  $('#youtube-frame').replaceChildren();
  youtubeKey=nextKey;
  if(clip){
   $('#youtube-watch').href=youtubeUrl(clip,false);
   $('#youtube-play').textContent=`유튜브 ${s.musicStage.seconds}초 재생`;
  }
 }
 $('#youtube-panel').hidden=!clip;
 if(!s||s.mode!=='music'||s.phase==='reveal'||(localClip&&localClip.key!==s.key)){
  stopLocalClip();
 }
}
$('#youtube-play').addEventListener('click',()=>{
 if(role!=='host'||!state?.hostClip)return;
 stopLocalClip();
 const frame=document.createElement('iframe');
 frame.title='YouTube 음악 퀴즈 플레이어';
 frame.allow='autoplay; encrypted-media; fullscreen; picture-in-picture';
 frame.referrerPolicy='strict-origin-when-cross-origin';
 frame.src=youtubeUrl(state.hostClip,true);
 $('#youtube-frame').replaceChildren(frame);
});
function stopLocalClip(){
 if(!localClip)return;
 clearTimeout(localClip.timer);
 localClip.audio.pause();
 if(localClip.src.startsWith('blob:'))URL.revokeObjectURL(localClip.src);
 localClip=null;
}
function playLocalClip(){
 stopLocalClip();
 $('#youtube-frame').replaceChildren();
 const src=audioFile?URL.createObjectURL(audioFile):state.hostAudio;
 const audio=new Audio(src);
 const clip={audio,src,key:state.key,timer:null};
 const duration=state.musicStage.seconds*1000;
 localClip=clip;
 audio.addEventListener('playing',()=>{if(localClip===clip)clip.timer=setTimeout(stopLocalClip,duration);},{once:true});
 audio.addEventListener('ended',()=>{if(localClip===clip)stopLocalClip();},{once:true});
 audio.play().catch(()=>{
  if(localClip===clip){stopLocalClip();toast('음원 재생에 실패했습니다.');}
 });
}
function couplePanel(s){
 const toggle=`<button id="couple-mode" class="secondary full" data-enabled="${!s.coupleMode}">${s.coupleMode?'개인전으로 바꾸기':'부부 모드 켜기'}</button>`;
 if(!s.coupleMode)return `<section class="panel"><h2>경기 방식 <span class="small">개인전</span></h2><p class="muted">부부 모드에서는 두 사람의 점수를 더해 순위를 정합니다.</p>${toggle}</section>`;
 const free=extras(s);
 pairPick=pairPick.filter(name=>free.some(p=>p.name===name));
 return `<section class="panel"><h2>경기 방식 <span class="small">부부 모드 · ${s.couples.length}쌍</span></h2>
  ${s.couples.map(c=>`<div class="couple-row"><span class="name">${E(c.name)}</span><button class="danger unpair" data-couple="${E(c.id)}">풀기</button></div>`).join('')}
  ${free.length?`<p class="muted">한 팀이 될 두 명을 고르세요. 묶지 않은 참가자는 번외로 참가합니다.</p>
   <div class="choices">${free.map(p=>`<button type="button" class="choice ${pairPick.includes(p.name)?'selected':''}" data-pair="${E(p.name)}" aria-pressed="${pairPick.includes(p.name)}">${E(p.name)}</button>`).join('')}</div>
   <button id="pair" class="full" ${pairPick.length===2?'':'disabled'}>부부로 묶기</button>`:`<p class="muted">${s.board.length?'모든 참가자를 묶었습니다.':'입장을 승인하면 여기에 이름이 나옵니다.'}</p>`}
  ${toggle}</section>`;
}
function lobby(s){
 if(role==='player')return hero(s)+`<section class="panel join center"><h2>입장 완료!</h2><div class="big">${E(s.me.name)}</div>${s.coupleMode?`<p>${coupleChip(s,s.me.name)}</p>`:''}<p class="muted">진행자가 시작하면 자동으로 이동합니다.</p><p class="small">현재 ${s.board.length}명 입장</p></section>`;
 if(role==='screen')return hero(s)+board(s);
 return hero(s)+`<div class="grid"><div>${qr(s)}${requests(s)}${couplePanel(s)}<section class="panel"><h2>게임 진행</h2><p class="muted">입장 요청을 모두 처리하${s.coupleMode?'고 부부를 한 쌍 이상 묶으':''}면 시작할 수 있습니다.</p><button data-action="advance" class="full" ${s.board.length&&!s.pending.length&&(!s.coupleMode||s.couples.length)?'':'disabled'}>챔피언십 시작 →</button><button data-action="reset" class="danger full">대기실 초기화</button><p class="small"><a href="${E(s.screenPath)}" target="_blank" rel="noopener">공용 화면 열기</a></p></section></div>${board(s)}</div>`;
}
function roundIntro(s){
 const round=s.rounds[s.r];
 const [play,score]=roundRules[round.mode];
 const main=`<section class="panel round-intro">
  <div class="status"><span>라운드 ${s.r+1} / ${s.rounds.length}</span><span>${round.count}문제 · 최대 ${round.maxPoints}점${round.answerTimeLimit?` · ${round.mode==='person'?'전체':'입력'} ${round.answerTimeLimit}초`:''}</span></div>
  <h1 class="question">${E(round.title)}</h1>
  <dl class="round-rules"><div><dt>하는 방법</dt><dd>${E(play)}</dd></div><div><dt>점수 받는 법</dt><dd>${E(score)}</dd></div></dl>
  ${['price','memory','stopwatch','reaction','tap'].includes(round.mode)?'<p class="small">기록이 같으면 공동 순위로 같은 점수를 받습니다.</p>':round.mode==='auction'?'<p class="small">공동 최고 입찰자는 모두 문제 점수를 받습니다.</p>':''}
  ${round.hasPractice?'<p class="muted">본게임 전에 연습게임을 한 번 진행합니다. 연습 점수는 순위에 반영되지 않습니다.</p>':''}
  ${role==='host'?`<div class="actions"><button data-action="advance">${round.hasPractice?'연습게임 열기':'첫 문제 열기'} →</button><button class="danger" data-action="reset">초기화</button></div>`:`<p class="muted">진행자가 ${round.hasPractice?'연습게임을':'첫 문제를'} 열면 시작합니다.</p>`}
 </section>`;
 return rounds(s)+(role==='player'?main+board(s):`<div class="grid"><div>${main}</div>${board(s)}</div>`);
}
function instruction(s){const q=s.question;return {price:'판매가를 원 단위로 입력하세요.',music:'들려주는 노래의 제목을 적으세요.',drama:'초성에 맞는 드라마 제목을 적으세요.',reaction:'각자 기기에서 초록색이 뜨는 순간 누르세요.',tap:`${q.seconds}초 동안 화면을 최대한 많이 터치하세요.`,memory:s.phase==='ready'?'물건을 기억하세요. 답변 접수 때 목록이 사라집니다.':'기억나는 물건을 모두 선택하세요. 틀린 선택은 맞힌 개수에서 뺍니다.',stopwatch:`시작 버튼을 누른 뒤 화면을 보지 않고 ${q.target}초에 정지하세요.`,unique:'1~30 중 다른 사람과 겹치지 않는 가장 작은 숫자를 고르세요.',auction:'남은 예산으로 비밀 입찰하세요. 제출한 입찰액은 모두 차감됩니다.'}[s.mode];}
function question(s){
 const q=s.question, stage=s.musicStage;
 const points=q.rankPoints?q.rankPoints.map((value,index)=>`${index+1}위 ${fmt(value)}점`).join(' · '):
  stage?`${stage.number}차 · ${stage.seconds}초 듣기 · ${stage.points}점`:q.cluePoints?`${fmt(q.points)}점 · 힌트 뒤 ${fmt(q.cluePoints)}점`:`${fmt(q.points)}점 문제`;
 const progress=s.practice?'연습게임':`문제 ${s.q+1} / ${s.rounds[s.r].count}`;
 const bar=s.practice?'':`<div class="bar"><span style="width:${(s.q+1)/s.rounds[s.r].count*100}%"></span></div>`;
 return `<div class="status"><span>ROUND ${String(s.r+1).padStart(2,'0')} / ${s.rounds.length} · ${E(labels[s.mode])}</span><span>${progress}</span></div>${bar}<div class="question-meta"><div class="eyebrow">${E(s.roundTitle)}</div>${s.mode==='music'&&!stage?'':`<span class="question-points">${points}</span>`}</div>${countdown(s)}<h1 class="question" id="question-prompt">${promptHtml(q)}</h1>${s.mode==='drama'&&s.phase==='open'?`<p id="clue-note" class="clue-note" role="status"${q.clue?'':' hidden'}>힌트! 가운데 글자 하나를 공개했습니다.</p>`:''}${q.hint?`<p class="muted">${E(q.hint)}</p>`:''}${questionPhoto(q)}<p class="muted">${E(instruction(s))}</p>${s.mode==='memory'&&s.phase==='ready'?`<div class="memory">${q.items.map(i=>`<div>${E(i)}</div>`).join('')}</div>`:''}`;
}
function answerLabel(s,v){if(v===null||v===undefined)return '미제출';if(Array.isArray(v))return v.join(', ');if(s.mode==='price')return fmt(v)+'원';if(s.mode==='stopwatch')return Number(v).toFixed(3)+'초';if(s.mode==='tap')return fmt(v)+'번';if(s.mode==='reaction')return v==='early'?'부정 출발':fmt(v)+' ms';return String(v);}
function result(s){
 const r=s.result, person=s.mode==='person';
 return `<section class="panel"><div class="eyebrow">${s.practice?'연습 결과 · 순위 미반영':person?'인물 퀴즈 결과':s.mode==='reaction'?'반응속도 결과':s.mode==='tap'?'연타 결과':'RESULT · 정답 공개'}</div>
 ${person&&!s.practice?'':`<div class="big">${['reaction','tap'].includes(s.mode)&&r.correct!==null?'최고 기록 ':''}${E(r.correct===null?'해당 없음':answerLabel(s,r.correct))}</div>`}
 ${questionPhoto({image:r.image,prompt:`${r.correct} 작품 썸네일`})}
 ${r.rows.map(v=>`<div class="resultline"><span class="name">${E(v.name)}</span><span>${person?'':`${E(answerLabel(s,v.answer))}<br>`}<span class="small">${E(v.detail)}</span></span><strong>${v.gain>=0?'+':''}${fmt(v.gain)}점</strong></div>`).join('')}</section>`;
}
function submissionTarget(s){return s.musicStage?.eligible??s.board.length;}
function hostControls(s){
 const stage=s.musicStage;
 const person=s.mode==='person';
 const openLabel=person?`${s.practice?'연습 ':''}${s.person.timeLimit}초 시작`:stage?`${s.practice?'연습 ':''}${stage.number}차 답변 접수 시작`:s.practice?'연습 답변 접수 시작':'답변 접수 시작';
 const closeLabel=person?'인물 퀴즈 마감 · 점수 공개':['reaction','tap'].includes(s.mode)?'접수 마감 · 기록 공개':stage&&!stage.last?`${stage.number}차 답변 마감`:'접수 마감 · 정답 공개';
 const more=!person&&s.q+1<s.rounds[s.r].count;
 const next=s.practice?'본게임 첫 문제 열기':more?'다음 문제':s.r+1<s.rounds.length?'다음 라운드 안내':'최종 결과 보기';
 const btn=s.phase==='ready'?`<button data-action="open">${openLabel}</button>`:s.phase==='open'?`<button data-action="close">${closeLabel}</button>`:`<button data-action="advance">${next} →</button>`;
 const audio=stage?`<div class="audio"><div class="warn">진행자용 정답: ${E(s.hostAnswer)}</div>${s.hostAudio?
  `<button id="playaudio" class="secondary">연습 음원 ${stage.seconds}초 재생</button>`:
  `<p class="small">유튜브 대신 재생할 파일을 이 기기에서 선택할 수 있습니다.</p><input id="audiofile" type="file" accept="audio/*"><button id="playaudio" class="secondary" ${audioFile?'':'disabled'}>로컬 음원 앞 ${stage.seconds}초 재생</button>`}</div>`:'';
 return `<div class="status"><span>${E(phases[s.phase])}</span>${s.phase==='reveal'||person?'':`<span>${s.count} / ${submissionTarget(s)}명 제출</span>`}</div>${audio}<div class="actions">${btn}<button data-action="reset" class="danger">초기화</button></div>`;
}
function personPlayer(s){
 const run=s.person.me;
 const feedback={correct:'정답 +1점',wrong:'오답 −1점',passed:'패스 · 0점'}[run.last];
 const form=run.image?`${questionPhoto({image:run.image,prompt:'인물 사진'})}
  <form id="answerform">
   <label class="field" for="answer">사진 속 인물 이름</label>
   <input id="answer" type="text" maxlength="120" required autocomplete="off">
   <div class="actions"><button type="submit">제출</button><button type="button" id="person-pass" class="secondary" ${run.passesLeft?'':'disabled'}>패스 ${run.passesLeft}회 남음</button></div>
  </form>`:`<div class="notice">${s.phase==='ready'?'진행자가 시작하면 사진이 표시됩니다.':run.answered===s.person.count?'모든 사진을 풀었습니다.':'결과 공개를 기다려 주세요.'}</div>`;
 return `<div class="status"><span>${run.image?`사진 ${run.answered+1} / ${s.person.count}`:`${run.answered} / ${s.person.count} 완료`}</span><strong>${s.practice?'연습':'이번 라운드'} ${fmt(run.points)}점</strong></div>
  ${feedback?`<p class="person-feedback" data-outcome="${run.last}" role="status">${feedback}</p>`:''}
  ${form}`;
}
function personRound(s){
 const scoring=s.phase==='reveal';
 const panel=`<section class="panel person-quiz"><h1 class="question">${s.practice?'인물 퀴즈 연습게임':'인물 퀴즈'}</h1>${countdown(s)}
  ${role==='player'&&!scoring?personPlayer(s):''}
  ${role!=='player'&&!scoring?`<p class="muted">${s.person.finished} / ${s.board.length}명 완료 · 각자 기기에서 응답</p>`:''}
  ${role==='host'?hostControls(s):''}</section>${scoring?result(s):''}`;
 return rounds(s)+(role==='player'?panel+board(s):`<div class="grid"><div>${panel}</div>${board(s)}</div>`);
}
function resetReaction(){
 if(reaction)clearTimeout(reaction.timer);
 reaction=null;
}
function reactionInput(s){
 if(!reaction)return '<button type="button" class="reaction-pad" id="reaction-start">반응속도 측정 시작</button>';
 if(reaction.value!==undefined)return `<div class="notice">${E(answerLabel(s,reaction.value))}</div><button type="button" class="secondary" id="reaction-retry">기록 제출</button>`;
 const ready=reaction.greenAt!==null;
 return `<button type="button" class="reaction-pad" data-signal="${ready?'go':'wait'}" id="reaction-tap">${ready?'지금 누르세요!':'기다리세요'}</button>`;
}
function startReaction(){
 if(reaction||state?.phase!=='open'||state.me?.submitted)return;
 const attempt={greenAt:null};
 reaction=attempt;
 render();
 $('#reaction-tap').focus();
 attempt.timer=setTimeout(()=>requestAnimationFrame(()=>{
  if(reaction!==attempt||attempt.value!==undefined||state?.phase!=='open')return;
  const pad=$('#reaction-tap');
  if(!pad)return;
  pad.dataset.signal='go';
  pad.textContent='지금 누르세요!';
  attempt.greenAt=performance.now();
 }),1500+Math.random()*3000);
}
function recordReaction(){
 if(!reaction||reaction.value!==undefined||state?.phase!=='open')return;
 reaction.value=reaction.greenAt===null?'early':Math.min(60000,Math.round(performance.now()-reaction.greenAt));
 clearTimeout(reaction.timer);
 const pad=$('#reaction-tap');
 pad.disabled=true;
 pad.textContent=answerLabel(state,reaction.value);
 const attempt=reaction;
 submit(attempt.value).finally(()=>{
  if(reaction===attempt&&state?.phase==='open'&&!state.me.submitted)render();
 });
}
// 연타 화면은 #app 밖에 띄운다. 폴링으로 화면을 다시 그려도 터치 수가 유지되고, 아래 버튼이 눌리지 않는다.
const TAP_COUNTDOWN=3000, TAP_QUIET=700;
function tapInput(s){
 if(!tap||tap.key!==s.key)return '<button type="button" class="reaction-pad" id="tap-start">시작</button><p class="small center">누르면 3초 뒤에 시작합니다.</p>';
 if(tap.done)return `<div class="notice">${E(answerLabel(s,tap.count))}</div><button type="button" class="secondary" id="tap-retry">기록 제출</button>`;
 return '<div class="notice">측정 중입니다.</div>';
}
function startTap(){
 if(tap||$('#tap-pad')||state?.phase!=='open'||state.me?.submitted)return;
 const now=performance.now(), pad=document.createElement('div');
 pad.id='tap-pad';
 pad.innerHTML='<div class="tap-time"></div><div class="tap-count"></div><div class="tap-note"></div>';
 tap={key:state.key,count:0,startAt:now+TAP_COUNTDOWN,endAt:now+TAP_COUNTDOWN+state.question.seconds*1000,done:false,closed:false,touchedAt:now,pad};
 const attempt=tap;
 // 확대, 스크롤, 길게 누르기, 글자 선택과 뒤따르는 클릭을 막는다. 터치마다 pointerdown이 한 번씩 온다.
 for(const type of ['touchstart','touchmove','touchend','contextmenu','selectstart','dblclick','gesturestart'])pad.addEventListener(type,e=>{if(e.cancelable)e.preventDefault();},{passive:false});
 pad.addEventListener('pointerdown',e=>{
  if(e.pointerType==='mouse'&&e.button!==0)return;
  const at=performance.now();
  attempt.touchedAt=at;
  if(attempt.done||attempt.closed||at<attempt.startAt||at>=attempt.endAt)return;
  attempt.count++;
  paintTap(attempt);
 });
 document.body.append(pad);
 attempt.timer=setInterval(()=>tickTap(attempt),50);
 tickTap(attempt);
 render();
}
function paintTap(attempt){
 const now=performance.now(), waiting=now<attempt.startAt, [time,count,note]=attempt.pad.children;
 const set=(el,text)=>{if(el.textContent!==text)el.textContent=text;};
 attempt.pad.dataset.stage=attempt.done||attempt.closed?'end':waiting?'wait':'go';
 set(time,attempt.done||attempt.closed?'끝!':waiting?'준비':`${(Math.max(0,attempt.endAt-now)/1000).toFixed(1)}초`);
 set(count,waiting&&!attempt.closed?String(Math.ceil((attempt.startAt-now)/1000)):String(attempt.count));
 set(note,attempt.closed||(attempt.done?'손을 떼면 닫힙니다.':waiting?'숫자가 사라지면 터치하세요!':'화면 아무 곳이나 터치!'));
}
function tickTap(attempt){
 const now=performance.now();
 if(!attempt.done&&!attempt.closed&&now>=attempt.endAt){
  attempt.done=true;
  attempt.endedAt=now;
  submitTap(attempt);
 }
 paintTap(attempt);
 // 시간이 끝난 뒤에도 두드리던 손가락이 다음 화면의 버튼을 누르지 않도록, 터치가 멎은 뒤에 닫는다.
 if((attempt.done||attempt.closed)&&now-Math.max(attempt.touchedAt,attempt.endedAt)>=TAP_QUIET){
  clearInterval(attempt.timer);
  attempt.pad.remove();
 }
}
function submitTap(attempt){
 submit(attempt.count).finally(()=>{
  if(tap===attempt&&state?.phase==='open'&&!state.me?.submitted)render();
 });
}
function stopTap(message){
 const attempt=tap;
 tap=null;
 if(attempt.done)return;
 attempt.closed=message;
 attempt.endedAt=performance.now();
}
function playerInput(s){if(s.me.submitted)return `<div class="notice">✓ 제출 완료<br>${E(answerLabel(s,s.me.answer))}<br><span class="small">${['reaction','tap'].includes(s.mode)?'기록 공개를 기다려 주세요.':s.musicStage&&!s.musicStage.last?'이번 답변을 마감할 때까지 기다려 주세요.':'정답 공개를 기다려 주세요.'}</span></div>`;
 if(s.mode==='reaction')return reactionInput(s);
 if(s.mode==='tap')return tapInput(s);
 if(s.mode==='memory')return `<div class="choices">${s.question.choices.map(x=>`<button type="button" class="choice ${selected.has(x)?'selected':''}" data-choice="${E(x)}">${E(x)}</button>`).join('')}</div><button class="full" id="memorysubmit">${selected.size}개 선택 · 제출</button>`;
 if(s.mode==='stopwatch')return `<div class="center"><div class="big">${measured!==null?measured.toFixed(3)+'초':started!==null?'측정 중…':'00.000'}</div>${measured!==null?'<button class="stop" id="stopsend">측정값 제출</button>':`<button class="stop" id="stopbtn">${started!==null?'STOP · 정지':'START · 시작'}</button>`}<div class="small">측정은 한 번만 할 수 있습니다.</div></div>`;
 const num=!['music','drama'].includes(s.mode);const extra=s.mode==='auction'?`<p class="warn">남은 입찰 포인트: ${s.me.budget} P</p>`:'';
 const label={price:'예상 가격 (원)',music:'곡 제목',drama:'드라마 제목',auction:'입찰 포인트',unique:'선택한 숫자'}[s.mode];
 return `${extra}<form id="answerform"><label class="field" for="answer">${label}</label><input id="answer" ${num?'type="number" inputmode="numeric" step="1" min="'+(s.mode==='unique'?1:0)+'" max="'+(s.mode==='unique'?30:s.mode==='auction'?s.me.budget:10000000000)+'"':'type="text" maxlength="120"'} required autocomplete="off" placeholder="답변 입력"><button class="full" type="submit">답변 제출</button></form>`;}
function activeControls(s){
 if(role==='host')return hostControls(s);
 if(s.phase==='reveal')return '';
 if(role==='screen')return `<div class="big">${s.phase==='open'?`${s.count} / ${submissionTarget(s)} 제출`:'준비 중'}</div>`;
 if(s.me.musicPoints)return `<div class="notice">✓ 정답 · ${s.me.musicPoints}점 확보<br><span class="small">이 문제의 정답 공개를 기다려 주세요.</span></div>`;
 if(s.phase==='open')return playerInput(s);
 return '<div class="notice">진행자가 답변 접수를 시작할 때까지 기다려 주세요.</div>';
}
function active(s){if(role==='player'&&!s.me)return `<section class="panel center"><h2>이미 경기가 시작되었습니다.</h2><p class="muted">진행자에게 문의하세요.</p></section>`;if(s.mode==='person')return personRound(s);const main=`<section class="panel">${s.practice?'<div class="notice">연습게임 · 연습 점수는 순위에 반영되지 않습니다.</div>':''}${question(s)}${activeControls(s)}</section>${s.phase==='reveal'?result(s):''}`;return rounds(s)+(role==='player'?main+board(s):`<div class="grid"><div>${main}</div>${board(s)}</div>`);}
function roundScores(s,round){
 const line=scores=>scores.sort((a,b)=>b[1]-a[1]).map(([n,v])=>`${E(n)} ${fmt(v)}점`).join(' · ');
 const players=line(Object.entries(round.awards));
 if(!s.coupleMode)return `<div class="muted">${players}</div>`;
 const couples=line(s.couples.map(c=>[c.name,c.members.reduce((sum,m)=>sum+(round.awards[m.name]??0),0)]));
 return `<div>${couples}</div><div class="small">개인: ${players}</div>`;
}
function finished(s){const ranked=rankedBoard(s.coupleMode?s.couples:s.board);const podium=ranked.filter(p=>p.rank<=3);const contested=ranked.filter(p=>p.rank<=(s.prizes.length||1));const ties=new Set(contested.map(p=>p.rank)).size<contested.length;return hero(s)+`<section class="panel center"><div class="eyebrow">FINAL LEADERBOARD</div><h2 style="margin-top:12px">${s.coupleMode?'부부 ':''}최종 순위</h2><div class="podium">${podium.map(p=>`<div class="winner"><div class="eyebrow">${p.rank}위</div><h3 style="margin:12px 0">${E(p.name)}</h3><div class="num">${fmt(p.total)}점</div></div>`).join('')}</div>${ties?`<p class="warn">${s.prizes.length?'상품 수상 순위가':'1위가'} 동점입니다. 진행자가 타이브레이크를 진행하세요.</p>`:''}</section>${board(s)}${s.coupleMode?playerBoard(s):''}<section class="panel"><h2>라운드별 점수</h2>${s.history.map(r=>`<h3 style="margin-top:20px">${E(r.title)}</h3>${roundScores(s,r)}`).join('')}</section>${role==='host'?'<button id="export" class="secondary">결과 CSV 저장</button> <button data-action="reset" class="danger">새 게임</button>':''}`;}
function render(){const s=state;if(!s)return;const old=$('#answer'),nick=$('#nickname');const keep=old&&renderKey===s.key?{v:old.value,focus:document.activeElement===old}:null,kn=nick?{v:nick.value,focus:document.activeElement===nick}:null;
 const keepReactionFocus=renderKey===s.key&&document.activeElement?.id==='reaction-tap';
 const previousRanks=captureRanks(s);
 const view={lobby,round_intro:roundIntro,finished}[s.phase]||active;
 app.innerHTML=(s.access?entry(s):header(s)+view(s))+'<div class="footer">우리집 송년회</div>';
 showRankMovement(previousRanks);
 renderKey=s.key;const input=$('#answer'), n=$('#nickname');if(input&&keep){input.value=keep.v;if(keep.focus)input.focus();}if(n&&kn){n.value=kn.v;if(kn.focus)n.focus();}
 if(keepReactionFocus)$('#reaction-tap')?.focus({preventScroll:true});
}
async function act(fn){if(busy)return;busy=true;try{await fn();lastSignature='';await poll();}catch(e){toast(e.message);}finally{busy=false;}}
async function submit(value,skip=false){
 if(timeLeft()===0){toast('답변 시간이 끝났습니다.');return;}
 await act(()=>api('/api/answer',{key:state.key,value,pass:skip}));
}
app.addEventListener('submit',e=>{e.preventDefault();if(e.target.id==='joinform'){const name=$('#nickname').value;act(async()=>{const r=await api('/api/join',{name});playerToken=r.token;localStorage.setItem('champ-player',playerToken);});}else if(e.target.id==='answerform'){const input=$('#answer');const v=input.value;if(v.trim())submit(input.type==='text'?v:Number(v));}});
for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{pressedAt=null;});
app.addEventListener('pointerdown',e=>{
 pressedAt=performance.now();
 if(e.isPrimary&&e.button===0&&e.target.closest('#reaction-tap'))recordReaction();
});
app.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
 if(b.dataset.action){const action=b.dataset.action;if(action==='reset'&&!confirm('모든 참가자와 점수를 초기화하고 새 초대 QR을 발급하시겠습니까?'))return;if(action==='advance'&&state.phase==='lobby'&&state.coupleMode){const others=extras(state);if(others.length&&!confirm(`${others.map(p=>p.name).join(', ')}님은 번외로 참가하고 부부 순위에서 빠집니다. 시작할까요?`))return;}if(action==='close'){const person=state.mode==='person';const missing=person?state.board.length-state.person.finished:submissionTarget(state)-state.count;if(missing>0&&timeLeft()!==0&&!confirm(person?`${missing}명이 아직 도전 중입니다. 마감할까요?`:`${missing}명이 아직 제출하지 않았습니다. 마감할까요?`))return;}act(()=>api('/api/host',{action,request:b.dataset.request}));}
 else if(b.classList.contains('remove'))act(()=>api('/api/host',{action:'remove',name:b.dataset.name}));
 else if(b.id==='couple-mode')act(()=>api('/api/host',{action:'couple_mode',enabled:b.dataset.enabled==='true'}));
 else if(b.classList.contains('unpair'))act(()=>api('/api/host',{action:'unpair',couple:b.dataset.couple}));
 else if(b.dataset.pair){const name=b.dataset.pair;pairPick=pairPick.includes(name)?pairPick.filter(n=>n!==name):[...pairPick,name].slice(-2);render();}
 else if(b.id==='pair')act(()=>api('/api/host',{action:'pair',names:pairPick}));
 else if(b.dataset.choice){const v=b.dataset.choice;if(selected.has(v))selected.delete(v);else selected.add(v);b.classList.toggle('selected',selected.has(v));$('#memorysubmit').textContent=`${selected.size}개 선택 · 제출`;}
 else if(b.id==='memorysubmit')submit([...selected]);
 else if(b.id==='person-pass')submit(null,true);
 else if(b.id==='stopbtn'){if(started===null){started=performance.now();}else{measured=(performance.now()-started)/1000;}render();}
 else if(b.id==='stopsend')submit(measured);
 else if(b.id==='reaction-start')startReaction();
 else if(b.id==='tap-start')startTap();
 else if(b.id==='tap-retry'){if(tap)submitTap(tap);}
 else if(b.id==='reaction-tap'&&e.detail===0)recordReaction();
 else if(b.id==='reaction-retry'){if(reaction)submit(reaction.value);}
 else if(b.id==='copyurl'){const inviteUrl=state.inviteUrl;if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(inviteUrl).then(()=>toast('주소 복사 완료')).catch(()=>prompt('초대 주소',inviteUrl));else prompt('초대 주소',inviteUrl);}
 else if(b.id==='playaudio'&&(audioFile||state.hostAudio))playLocalClip();
 else if(b.id==='export'){const s=state;const csv=x=>'"'+String(x).replace(/^[=+\-@]/,"'$&").replace(/"/g,'""')+'"';const couple=p=>{const c=s.couples.find(c=>c.members.some(m=>m.name===p.name));return c?[c.name,c.total]:['번외',''];};const rows=[['이름','누적점수',...s.history.map(r=>r.title),...(s.coupleMode?['부부','부부 합계']:[])],...s.board.map(p=>[p.name,p.total,...s.history.map(r=>r.awards[p.name]??0),...(s.coupleMode?couple(p):[])])];const u=URL.createObjectURL(new Blob(['\ufeff'+rows.map(row=>row.map(csv).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=u;a.download='yearend-results.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);}
});
app.addEventListener('change',e=>{if(e.target.id==='audiofile'){audioFile=e.target.files[0];$('#playaudio').disabled=!audioFile;}});
poll();setInterval(poll,700);setInterval(paintCountdown,100);
