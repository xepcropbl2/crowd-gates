(() => {
"use strict";

const tg = window.Telegram?.WebApp || {};
tg.ready?.();
tg.expand?.();
tg.setHeaderColor?.("#081321");
tg.setBackgroundColor?.("#081321");
tg.disableVerticalSwipes?.();

const W = 720, H = 1280;
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d", { alpha: false });
const DPR = Math.min(window.devicePixelRatio || 1, 2.5);
canvas.width = W * DPR;
canvas.height = H * DPR;
ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

const MAX_ACTIVE_UNITS = 120;
const S = {
  state: "loading", user: null, level: 1, rating: 0,
  cannonX: W / 2, crowd: 18, reserve: 18, mobs: [], gates: [],
  particles: [], stars: [], bossProjectiles: [], elapsed: 0, lastShot: 0, lastWave: 0,
  baseHP: 520, baseMaxHP: 520, cannonHP: 220, cannonMaxHP: 220,
  kills: 0, reward: 0, ratingGain: 0, runId: null,
  dragging: false, runStarting: false, finishPending: false, menuSelection: 0,
  finishError: "", upgradeBusy: false, upgradeError: "", selectedUpgrade: null, pendingUpgradeChoice: null,
  bossRewardChoice: null, coinReward:0, shopBusy:false, shopError:"",

  nextGateId: 1, lastFrame: performance.now(), shake: 0,
  spawnIndex: 0, nextRangedAt: 0, enemyWaveIndex: 0,
  toast: "", toastUntil: 0, boss: null, bossEligible: false, bossSpawned: false, bossDefeated: false, bossPhase: false, eliteBuff: null
};
const API = location.origin;
const CANNONS = {
  standard:{name:"СТАНДАРТНАЯ",price:0,damage:1,fire:1,armor:1,desc:"Сбалансированная пушка"},
  assault:{name:"ШТУРМОВАЯ",price:350,damage:1.20,fire:1.08,armor:1,desc:"+20% урона · +8% скорострельности"},
  rapid:{name:"СКОРОСТРЕЛЬНАЯ",price:2200,damage:1,fire:1.28,armor:.95,desc:"+28% скорострельности"},
  siege:{name:"ОСАДНАЯ",price:8000,damage:1.45,fire:.88,armor:1.15,desc:"+45% урона · +15% брони"},
  bastion:{name:"БАСТИОН",price:25000,damage:1.15,fire:1,armor:1.55,desc:"+55% брони · +15% урона"}
};
function cannonSpec(){return CANNONS[S.user?.selected_cannon]||CANNONS.standard;}
function weaponStats(){
  const c=cannonSpec(), damageLevel=1+(Math.max(1,S.user?.damage||1)-1)*.25;
  const fireLevel=1000/fireDelayFor(Math.max(1,S.user?.fire_rate||1));
  const baseHp=220+(Math.max(1,S.user?.cannon_hp||1)-1)*20;
  return {damage:damageLevel*c.damage,fire:fireLevel*c.fire,hp:Math.round(baseHp*c.armor),cannon:c};
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
function fireDelayFor(level) {
  const rank=Math.max(0,(Number(level)||1)-1);
  return Math.max(58,260/Math.pow(1.12,rank));
}

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-Init-Data": tg.initData || "" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!res.ok) {
    let message = "Ошибка сервера";
    try { const data = await res.json(); message = data.detail || data.message || message; }
    catch (_) { message = (await res.text()) || message; }
    throw new Error(message);
  }
  return res.json();
}

function viewport() {
  const vv = window.visualViewport;
  const widths = [Number(tg.viewportWidth), vv?.width, innerWidth, document.documentElement.clientWidth].filter(v => v > 0 && Number.isFinite(v));
  const heights = [Number(tg.viewportStableHeight), Number(tg.viewportHeight), vv?.height, innerHeight, document.documentElement.clientHeight].filter(v => v > 0 && Number.isFinite(v));
  return { w: Math.min(...widths), h: Math.min(...heights) };
}
function resize() {
  const v = viewport();
  document.documentElement.style.setProperty("--tg-viewport-height", v.h + "px");
  const scale = Math.min(v.w / W, v.h / H);
  canvas.style.width = (W * scale) + "px";
  canvas.style.height = (H * scale) + "px";
}
resize();
window.addEventListener("resize", resize);
window.addEventListener("orientationchange", () => setTimeout(resize, 120));
window.visualViewport?.addEventListener("resize", resize);
tg.onEvent?.("viewportChanged", resize);
tg.onEvent?.("safeAreaChanged", resize);
tg.onEvent?.("contentSafeAreaChanged", resize);

function rounded(x, y, w, h, r) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
}
function panel(x, y, w, h, r = 18, fill = "rgba(8,20,37,.88)", stroke = "rgba(159,210,255,.18)") {
  ctx.save(); rounded(x,y,w,h,r); ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = stroke; ctx.stroke(); ctx.restore();
}
function text(str, x, y, size, color = "#fff", weight = 700, align = "center") {
  ctx.save(); ctx.font = weight + " " + size + "px system-ui, -apple-system, sans-serif";
  ctx.textAlign = align; ctx.textBaseline = "middle"; ctx.fillStyle = color; ctx.fillText(String(str), x, y); ctx.restore();
}
function bar(x,y,w,h,p,color) {
  ctx.save(); rounded(x,y,w,h,h/2); ctx.fillStyle = "rgba(255,255,255,.12)"; ctx.fill();
  rounded(x,y,w*clamp(p,0,1),h,h/2); ctx.fillStyle = color; ctx.fill(); ctx.restore();
}
function makeGate(x,y,type,extra={}) {
  return { id:S.nextGateId++, x,y,w:extra.w||170,h:72,type:type || gateType(), count:0, pulse:rand(0,6.28), ...extra };
}
function gateType() {
  // Math gates stay focused on growing the crowd; division is delayed until level 4.
  const r=Math.random();
  if(S.level<4) return r<.66?"x2":"x3";
  const divisionChance=S.level<8?.10:.14;
  if(r<divisionChance) return "div2";
  return r<divisionChance+.56?"x2":"x3";
}
function tacticalGateType() {
  const pool=["damage","shield","speed","size"];
  return pool[Math.floor(Math.random()*pool.length)];
}
function makeGateRow(y,index) {
  const rowId="row"+index;
  // Two meaningful choices per row keep the battlefield open and readable.
  const types=[gateType(),tacticalGateType()];
  if(Math.random()<.35)types[0]=gateType();
  const xs=[rand(185,285),rand(435,535)];
  if(Math.random()<.5)xs.reverse();
  return xs.map((x,i)=>makeGate(x,y,types[i],{rowId,lane:null,w:160}));
}
function makeGates() {
  // Start with just two rows (four gates total); later rows arrive less often.
  return [350,850].flatMap((y,index)=>makeGateRow(y,index));
}
function reset(level) {
  S.level = Math.max(1, level || 1);
  S.enemyWaveIndex=0;
  S.mobs.length = 0; S.particles.length = 0; S.bossProjectiles.length = 0; S.gates = makeGates();
  S.elapsed = 0; S.lastShot = 0; S.lastWave = 0; S.kills = 0;
  S.spawnIndex = 0; S.nextRangedAt = 0; S.nextGateAt = 10500; S.nextGateRow = 2;
  S.boss=null; S.bossSpawned=false; S.bossDefeated=false; S.bossPhase=false;
  S.bossEligible=S.level===2 || (S.level>2 && Math.random()<0.25);
  S.baseMaxHP = 520 + S.level * 55; S.baseHP = S.baseMaxHP;
  S.cannonMaxHP = Math.round((220 + Math.max(0,((S.user?.cannon_hp || 1)-1)*20))*cannonSpec().armor);
  S.cannonHP = S.cannonMaxHP;
  S.reserve = Infinity; // Unlimited stream; holding the screen controls production.
  S.crowd = 0; S.reward = 0; S.ratingGain = 0;
  S.runId = null; S.runStarting = false; S.finishPending = false;
  S.bossRewardChoice=null; S.coinReward=0;
  S.finishError = ""; S.upgradeBusy = false; S.upgradeError = ""; S.selectedUpgrade=null; S.pendingUpgradeChoice=null;
  S.dragging = false; S.shake = 0; S.state = "menu";
}
function particle(x,y,color,n=8,power=3) {
  for (let i=0;i<n && S.particles.length<260;i++) {
    const a = rand(0,Math.PI*2), speed = rand(.5,power);
    S.particles.push({x,y,vx:Math.cos(a)*speed,vy:Math.sin(a)*speed,life:rand(18,38),max:38,size:rand(2,5),color});
  }
}
function spawnBlue(x) {
  const cycle=["assault","assault","marksman","assault","heavy"];
  const kind=cycle[S.spawnIndex++%cycle.length];
  const elite=S.eliteBuff&&S.level<=S.eliteBuff.throughLevel?S.eliteBuff.type:null;
  const power=(1+Math.max(0,(S.user?.damage||1)-1)*.25)*cannonSpec().damage*(elite==="heavy"?1.5:1);
  const unit={
    x:clamp(x,42,W-42),originX:clamp(x,42,W-42),
    y:H-175,prevY:H-175,team:"blue",kind,
    speed:rand(6.7,8.2)*(kind==="heavy"?.78:kind==="marksman"?.94:1),
    hp:kind==="heavy"?3:kind==="marksman"?1:2,
    maxHp:kind==="heavy"?3:kind==="marksman"?1:2,
    damage:power*(kind==="heavy"?1.55:kind==="marksman"?.8:1),
    shield:elite==="aegis"?1:0,
    range:kind==="marksman"?142:0,nextShot:0,
    radius:kind==="heavy"?25:kind==="marksman"?19:21,
    mass:kind==="heavy"?3.08:kind==="marksman"?1.16:1.38,
    vx:rand(-.35,.35),vy:0,contactCooldown:0,
    passed:new Set(),phase:rand(0,6)
  };
  S.mobs.push(unit);
}
function spawnRed() {
  const alive=S.mobs.reduce((n,m)=>n+(m.team==="red"&&!m.dead?1:0),0);
  const count=Math.min(12,5+Math.floor((S.level-1)*.45));
  const scale=1+Math.min(1.8,(S.level-1)*.115);
  const damageScale=1+Math.min(1.5,(S.level-1)*.085);
  const speed=Math.min(5.2,2.25+S.level*.075);
  S.enemyWaveIndex++;
  for(let i=0;i<count&&alive+i<60&&S.mobs.length<MAX_ACTIVE_UNITS;i++){
    const r=Math.random(),kind=r<.2?"tank":r<.55?"runner":"soldier";
    const y=rand(138,168),x=rand(48,W-48),targetX=clamp(S.cannonX+rand(-125,125),48,W-48);
    S.mobs.push({x,targetX,
      y,prevY:y,team:"red",kind,
      hp:Math.ceil((kind==="tank"?4:kind==="runner"?2:1)*scale),
      maxHp:Math.ceil((kind==="tank"?4:kind==="runner"?2:1)*scale),
      damage:(kind==="tank"?2.2:kind==="runner"?1.35:1)*damageScale,
      speed:kind==="runner"?speed*1.3:kind==="tank"?speed*.72:speed,
      radius:kind==="tank"?28:kind==="runner"?18:21,
      mass:kind==="tank"?3.85:kind==="runner"?1.05:1.38,
      vx:rand(-.18,.18),vy:0,contactCooldown:0,phase:rand(0,6)
    });
  }
}
async function startRun() {
  if(S.runStarting || S.state!=="ready") return;
  S.runStarting=true;
  try {
    const r=await api("/api/run/start",{});
    S.runId=r.run_id; S.level=r.level||S.level; S.state="playing";
  } catch(e) {
    S.state="menu"; S.toast="Не удалось начать раунд"; S.toastUntil=performance.now()+2400;
    S.dragging=false; console.error(e);
  } finally { S.runStarting=false; }
}
async function finish(win) {
  if(S.finishPending || !S.runId) return;
  S.finishPending=true; S.finishError="";
  try {
    const r=await api("/api/run/finish",{run_id:S.runId,win,kills:S.kills,boss_defeated:!!S.bossDefeated,boss_reward_choice:S.bossRewardChoice});
    S.user=r.user; S.rating=r.user.rating||0;
    S.eliteBuff=r.user.boss_buff_type?{type:r.user.boss_buff_type,throughLevel:r.user.boss_buff_until_level||0}:null;S.reward=r.reward||0;S.ratingGain=r.rating_gain||0;S.coinReward=r.coin_reward||0;
    if(win&&S.pendingUpgradeChoice){const choice=S.pendingUpgradeChoice;S.finishPending=false;await applyUpgrade(choice);}
  } catch(e) {
    const detail=String(e?.message||"неизвестная ошибка").slice(0,90);
    S.finishError="ОШИБКА СОХРАНЕНИЯ: "+detail+" · нажми, чтобы повторить";
    console.error("Crowd Gates finish failed:",e);
  } finally { S.finishPending=false; }
}
function endRun(win,reason="") {
  if(S.state!=="playing") return;
  if(win&&S.bossEligible&&!S.bossSpawned){beginBossPhase();return;}
  completeStage(win,reason);
}
function beginBossPhase(){
  S.bossSpawned=true;S.bossPhase=true;S.bossDefeated=false;S.bossProjectiles.length=0;S.dragging=false;
  // Clear enemy attackers but keep friendly troops and the open-field gate course for the boss fight.
  S.mobs=S.mobs.filter(m=>m.team==="blue"&&!m.dead);S.lastWave=S.elapsed;S.lastShot=0;
  const type=["crusher","hunter","devourer"][(S.level-2)%3];
  // Boss health grows sub-linearly so upgrades remain meaningful through stage 100.
  const scaledHp=1050+S.level*14+Math.pow(S.level,1.12)*5;
  const specs={
    crusher:{hp:Math.round(scaledHp*1.12),radius:66,timer:60000,moveEvery:3900,attackEvery:3900,moveRate:.00034},
    hunter:{hp:Math.round(scaledHp*.92),radius:43,timer:60000,moveEvery:2200,attackEvery:4200,moveRate:.00085},
    devourer:{hp:Math.round(scaledHp*1.04),radius:58,timer:60000,moveEvery:2500,attackEvery:4300,moveRate:.00072}
  };
  const spec=specs[type];
  S.boss={type,x:rand(170,550),y:rand(340,760),targetX:rand(90,630),targetY:rand(330,900),
    nextMoveAt:S.elapsed+spec.moveEvery,moveEvery:spec.moveEvery,moveRate:spec.moveRate,
    hp:spec.hp,maxHp:spec.hp,radius:spec.radius,timer:spec.timer,attackAt:S.elapsed+2400,
    attackEvery:spec.attackEvery,hitAt:0,flash:0,warning:null,recoverUntil:0,damageFxAt:0};
  S.toast=type==="devourer"?"ПОЖИРАТЕЛЬ! НЕ ДАЙ ЕМУ ПОГЛОТИТЬ ОТРЯД":type==="hunter"?"ОХОТНИК! СЛЕДИ ЗА ЕГО РЫВКАМИ":"РАЗРУШИТЕЛЬ! УХОДИ ОТ УДАРНОЙ ВОЛНЫ";S.toastUntil=performance.now()+4200;
}
async function applyUpgrade(choice){
  if(S.upgradeBusy||!choice)return;
  S.upgradeBusy=true;S.finishPending=true;S.upgradeError="";S.pendingUpgradeChoice=choice;
  try{
    const r=await api("/api/run/finish",{run_id:S.runId,win:true,kills:S.kills,boss_defeated:!!S.bossDefeated,boss_reward_choice:S.bossRewardChoice,upgrade_choice:choice});
    S.user=r.user;S.rating=r.user.rating||0;S.reward=r.reward||0;S.ratingGain=r.rating_gain||0;S.coinReward=r.coin_reward||0;
    S.eliteBuff=r.user.boss_buff_type?{type:r.user.boss_buff_type,throughLevel:r.user.boss_buff_until_level||0}:null;
    S.selectedUpgrade=null;S.pendingUpgradeChoice=null;S.finishError="";S.finishPending=false;
    clearPausedGame();reset(r.user.level||S.level+1);S.state="ready";startRun();
  }catch(err){
    S.finishPending=false;S.upgradeError="Не удалось сохранить победу и усиление. Нажми «ПРОДОЛЖИТЬ», чтобы повторить.";console.error(err);
  }finally{S.upgradeBusy=false;}
}
function previewRunRewards(win){
  const survived=Math.max(0,Math.min(3600,Math.floor(S.elapsed/1000)));
  if(!win)return {reward:0,ratingGain:S.kills+Math.floor(survived/4)};
  const bossBonus=S.bossDefeated?Math.min(120,35+S.level*5):0;
  return {reward:bossBonus,ratingGain:S.level*20+S.kills*3+Math.floor(survived/2)+bossBonus};
}
function completeStage(win,reason=""){
  const preview=previewRunRewards(win);S.reward=preview.reward;S.ratingGain=preview.ratingGain;
  S.state=win?"win":"lose";S.dragging=false;S.reason=reason;S.bossPhase=false;S.boss=null;S.selectedUpgrade=null;clearPausedGame();
  // Commit the result and boss reward immediately. The selected free upgrade is attached
  // idempotently afterward, so closing the app on the victory screen cannot erase the reward.
  finish(win);
}
function unitRadius(m){
  if(Number.isFinite(m.radius))return m.radius;
  return m.kind==="tank"||m.kind==="heavy"?18:m.kind==="runner"?12:15;
}
function unitMass(m){
  if(Number.isFinite(m.mass))return m.mass;
  return m.kind==="tank"?2.8:m.kind==="heavy"?2.25:m.kind==="runner"?.72:1;
}
function solveUnitCollisions(k){
  // Spatial hashing keeps collision work close to linear even with several hundred units.
  const cell=64;
  for(let pass=0;pass<2;pass++){
    const grid=new Map();
    for(let i=0;i<S.mobs.length;i++){
      const m=S.mobs[i];if(m.dead)continue;
      const key=Math.floor(m.x/cell)+":"+Math.floor(m.y/cell);
      if(!grid.has(key))grid.set(key,[]);
      grid.get(key).push(i);
    }
    for(let i=0;i<S.mobs.length;i++){
      const a=S.mobs[i];if(a.dead)continue;
      const cx=Math.floor(a.x/cell),cy=Math.floor(a.y/cell);
      for(let ox=-1;ox<=1;ox++)for(let oy=-1;oy<=1;oy++){
        const bucket=grid.get((cx+ox)+":"+(cy+oy));if(!bucket)continue;
        for(const j of bucket){
          if(j<=i)continue;
          const b=S.mobs[j];if(b.dead)continue;
          let dx=b.x-a.x,dy=b.y-a.y;
          const min=unitRadius(a)+unitRadius(b);
          const d2=dx*dx+dy*dy;if(d2>=min*min)continue;
          let dist=Math.sqrt(d2);
          if(dist<.001){const angle=((i*37+j*19)%360)*Math.PI/180;dx=Math.cos(angle);dy=Math.sin(angle);dist=1;}
          const nx=dx/dist,ny=dy/dist,overlap=min-dist;
          const invA=1/unitMass(a),invB=1/unitMass(b),total=invA+invB;
          // Heavy units resist displacement; light units are pushed farther away.
          const correction=Math.min(overlap*.72,9);
          a.x-=nx*correction*(invA/total);a.y-=ny*correction*(invA/total);
          b.x+=nx*correction*(invB/total);b.y+=ny*correction*(invB/total);
          const bounce=Math.min(2.6,.45+overlap*.055);
          a.vx-=nx*bounce*(invA/total);a.vy-=ny*bounce*(invA/total);
          b.vx+=nx*bounce*(invB/total);b.vy+=ny*bounce*(invB/total);
          // Combat damage is applied on contact with a short cooldown, not every frame.
          if(a.team!==b.team&&a.contactCooldown<=0&&b.contactCooldown<=0){
            const blue=a.team==="blue"?a:b,red=a.team==="red"?a:b;
            red.hp-=(blue.damage||1);
            if((blue.shield||0)>0)blue.shield--;
            else blue.hp-=(red.damage||1);
            a.contactCooldown=b.contactCooldown=380;
            particle((a.x+b.x)/2,(a.y+b.y)/2,"#ffd27a",3,1.8);
            if(red.hp<=0&&!red.dead){red.dead=true;S.kills++;particle(red.x,red.y,"#ff7187",7,2.8);}
            if(blue.hp<=0&&!blue.dead){blue.dead=true;particle(blue.x,blue.y,"#54dcff",4,1.8);}
          }
        }
      }
    }
  }
  for(const m of S.mobs){
    if(m.dead)continue;
    m.x=clamp(m.x,unitRadius(m)+8,W-unitRadius(m)-8);
    m.vx=clamp(m.vx,-3.2,3.2);m.vy=clamp(m.vy,-2.8,2.8);
  }
}
function update(dt) {
  if(S.state!=="playing") return;
  const k=dt/16.667, now=S.elapsed;
  S.elapsed += dt;
  // Gates remain active during the boss round: troops can still gain multipliers and tactical buffs.
  for(const g of S.gates) {
    g.prevY=g.y; g.y+=1.05*k; g.pulse+=.045*k;
    if(g.moving) g.x=g.baseX+Math.sin(S.elapsed*g.moveRate+g.phase)*g.amplitude;
  }
  S.gates=S.gates.filter(g=>g.y<=H+100);
  while(S.elapsed>=S.nextGateAt){S.gates.push(...makeGateRow(290,S.nextGateRow++));S.nextGateAt+=10500;}
  for(const p of S.particles) { p.x+=p.vx*k; p.y+=p.vy*k; p.life-=k; p.vx*=.985; p.vy*=.985; }
  S.particles=S.particles.filter(p=>p.life>0);

  const elite=S.eliteBuff&&S.level<=S.eliteBuff.throughLevel?S.eliteBuff.type:null;
  const fireDelay=fireDelayFor(S.user?.fire_rate||1)/cannonSpec().fire*(elite==="overdrive"?.68:1);
  if(S.dragging && S.mobs.length<MAX_ACTIVE_UNITS && now-S.lastShot>=fireDelay) {
    S.lastShot=now; spawnBlue(S.cannonX);
  }
  if(S.boss){
    const b=S.boss;b.timer-=dt;b.flash=Math.max(0,b.flash-dt);
    // Freeze the boss while its telegraphed attack resolves; Hunter also has a readable recovery window.
    const hunterRecovering=b.type==="hunter"&&S.elapsed<(b.recoverUntil||0);
    if(!b.warning&&!hunterRecovering){
      if(S.elapsed>=b.nextMoveAt){
        b.targetX=rand(85,635);b.targetY=rand(330,900);
        b.nextMoveAt=S.elapsed+b.moveEvery;
      }
      const move=1-Math.exp(-dt*b.moveRate);
      b.x+=(b.targetX-b.x)*move;b.y+=(b.targetY-b.y)*move;
    }
    if(b.warning&&S.elapsed>=b.warning.until){
      const w=b.warning;
      if(w.kind==="slam"||w.kind==="pull"){
        for(const unit of S.mobs){
          if(unit.dead||unit.team!=="blue")continue;
          const dx=unit.x-w.x,dy=unit.y-w.y;
          if(dx*dx+dy*dy<w.radius*w.radius){
            const d=Math.max(1,Math.hypot(dx,dy));
            if(w.kind==="pull"){
              if((unit.shield||0)>0)unit.shield--;else unit.hp-=w.damage;
              unit.vx-=dx/d*6;unit.vy-=dy/d*6;
              if(d<b.radius+unitRadius(unit)+22){unit.dead=true;b.hp=Math.min(b.maxHp,b.hp+28);}
            }else{
              if((unit.shield||0)>0)unit.shield--;else unit.hp-=w.damage;
              unit.vx+=dx/d*7;unit.vy+=dy/d*5;
            }
            particle(unit.x,unit.y,w.kind==="pull"?"#a58cff":"#ff987e",3,2.5);
            if(unit.hp<=0)unit.dead=true;
          }
        }
      } else if(w.kind==="dash"){
        const dx=w.toX-w.fromX,dy=w.toY-w.fromY,len2=dx*dx+dy*dy;
        for(const unit of S.mobs){
          if(unit.dead||unit.team!=="blue")continue;
          const t=clamp(((unit.x-w.fromX)*dx+(unit.y-w.fromY)*dy)/(len2||1),0,1);
          const px=w.fromX+dx*t,py=w.fromY+dy*t;
          if((unit.x-px)**2+(unit.y-py)**2<68*68){
            if((unit.shield||0)>0)unit.shield--;else unit.hp-=1.5;
            unit.vx+=(dx/(Math.sqrt(len2)||1))*9;unit.vy+=(dy/(Math.sqrt(len2)||1))*9;
            particle(unit.x,unit.y,"#ff7192",4,3);
            if(unit.hp<=0)unit.dead=true;
          }
        }
        b.x=w.toX;b.y=w.toY;
        b.targetX=b.x;b.targetY=b.y;b.recoverUntil=S.elapsed+900;b.nextMoveAt=S.elapsed+1500;
      }
      b.warning=null;b.attackAt=S.elapsed+b.attackEvery;
    }
    if(!b.warning&&S.elapsed>=b.attackAt){
      if(b.type==="crusher")b.warning={kind:"slam",x:b.x,y:b.y,radius:235,damage:2,until:S.elapsed+950};
      else if(b.type==="hunter")b.warning={kind:"dash",fromX:b.x,fromY:b.y,toX:rand(80,640),toY:rand(280,900),until:S.elapsed+820};
      else b.warning={kind:"pull",x:b.x,y:b.y,radius:245,damage:1.15,until:S.elapsed+1000};
    }
    if(b.timer<=0){S.bossDefeated=false;completeStage(true,"Бонусный бой завершён: босс не побеждён");return;}
  }
  const waveDelay=Math.max(1450,2400-S.level*55);
  if(!S.bossPhase&&now-S.lastWave>=waveDelay){S.lastWave=now;spawnRed();}

  const born=[];
  const initial=S.mobs.length;
  for(let i=0;i<initial;i++){
    const m=S.mobs[i]; if(m.dead) continue;
    m.prevY=m.y;
    m.contactCooldown=Math.max(0,(m.contactCooldown||0)-dt);
    m.x+=(m.vx||0)*k;m.y+=(m.vy||0)*k;
    const drag=Math.pow(.84,k);m.vx=(m.vx||0)*drag;m.vy=(m.vy||0)*drag;
    if(m.team==="blue"){
      // Troops never home in on bosses: they keep moving in the direction set by the player.
      m.y-=m.speed*k;
      for(const g of S.gates){
        if(Math.abs(m.y-g.y)>100 || m.passed.has(g.id)) continue;
        const before=m.prevY-g.prevY, after=m.y-g.y;
        if(before>0 && after<=0 && Math.abs(m.x-g.x)<g.w/2+12){
          m.passed.add(g.id); particle(m.x,g.y,g.type==="div2"?"#ff6882":"#54dcff",6,2.4);
          if(g.type==="x2"||g.type==="x3"||g.type==="x5"||g.type==="x10"){
            const extra=g.type==="x2"?1:g.type==="x3"?2:g.type==="x5"?4:9;
            for(let n=0;n<extra && S.mobs.length+born.length<MAX_ACTIVE_UNITS;n++){
              const spread=(n-(extra-1)/2)*7;
              born.push({...m,x:clamp(m.x+spread+rand(-3,3),28,W-28),passed:new Set(m.passed)});
            }
          } else if(g.type==="div2") {
            g.count++; if(g.count%2===0) m.dead=true;
          } else if(g.type==="damage") {
            m.damage*=1.45; m.buff="УРОН";
          } else if(g.type==="shield") {
            m.shield=Math.min(3,(m.shield||0)+1); m.buff="ЩИТ";
          } else if(g.type==="speed") {
            m.speed*=1.24; m.damage*=1.12; m.buff="РЫВОК";
          } else if(g.type==="size") {
            m.radius=Math.min(38,unitRadius(m)*1.20); m.mass=Math.min(6.2,unitMass(m)*1.25);
            m.hp+=1; m.maxHp+=1; m.damage*=1.10; m.speed*=.96; m.buff="ТЯЖЁЛЫЙ";
          }
        }
      }
      if(m.y<145){
        m.dead=true;
        if(S.bossPhase&&S.boss){
          // Troops that cross the enemy line damage the fortress or contribute to the boss assault.
          S.boss.hp-=Math.min(1.8,Math.max(.7,m.damage||1)*.12);
          S.boss.flash=100;
          particle(m.x,150,"#ffd36e",3,1.8);
        }else{
          S.baseHP-=3*(m.damage||1);
          if(S.mobs.length<100)particle(m.x,150,"#4ee5c1",3,1.5);
          if(S.baseHP<=0){endRun(true);return;}
        }
      }
    } else {
      m.y+=m.speed*k;
      const targetX=clamp(m.targetX??S.cannonX,42,W-42);
      m.x+=(targetX-m.x)*(1-Math.pow(.992,k));
      if(m.y>H-168){m.dead=true;S.cannonHP-=m.damage?m.damage*8:(m.kind==="tank"?18:10);S.shake=8;if(S.mobs.length<100)particle(m.x,H-165,"#ff5876",6,2.5);if(S.cannonHP<=0){endRun(false,"Оборона прорвана");return;}}
    }
    m.phase+=.09*k;
  }
  if(born.length) S.mobs.push(...born.slice(0,Math.max(0,MAX_ACTIVE_UNITS-S.mobs.length)));

  solveUnitCollisions(k);
  if(S.boss){
    const b=S.boss;
    // A limited front line fires visible projectiles. Proximity alone never deals damage.
    const shooters=S.mobs
      .filter(unit=>!unit.dead&&unit.team==="blue"&&Math.hypot(unit.x-b.x,unit.y-b.y)<470)
      .sort((a,z)=>Math.hypot(a.x-b.x,a.y-b.y)-Math.hypot(z.x-b.x,z.y-b.y))
      .slice(0,14);
    for(const unit of shooters){
      if(S.elapsed<(unit.nextBossShot||0)||S.bossProjectiles.length>=90)continue;
      unit.nextBossShot=S.elapsed+820+(unit.kind==="heavy"?120:0);
      const dx=b.x-unit.x,dy=b.y-unit.y,d=Math.max(1,Math.hypot(dx,dy));
      const progression=1+Math.min(.65,(S.level-1)*.006);
      const damage=Math.min(11,5.2*(unit.damage||1)*progression);
      S.bossProjectiles.push({x:unit.x,y:unit.y,vx:dx/d*13,vy:dy/d*13,damage,life:1000});
    }
    for(let i=S.bossProjectiles.length-1;i>=0;i--){
      const shot=S.bossProjectiles[i];
      shot.x+=shot.vx*k;shot.y+=shot.vy*k;shot.life-=dt;
      if((shot.x-b.x)**2+(shot.y-b.y)**2<(b.radius+9)**2){
        b.hp-=shot.damage;b.flash=150;
        particle(shot.x,shot.y,b.type==="hunter"?"#ff9bd5":"#ffe08a",4,2.6);
        S.bossProjectiles.splice(i,1);
        continue;
      }
      if(shot.life<=0||shot.x<0||shot.x>W||shot.y<0||shot.y>H)S.bossProjectiles.splice(i,1);
    }
    if(b.hp<=0){
      S.bossDefeated=true;S.mobs=[];S.bossProjectiles.length=0;
      S.toast="БОСС ПОВЕРЖЕН! ВЫБЕРИ НАГРАДУ";S.toastUntil=performance.now()+2200;
      S.state="bossReward";S.dragging=false;return;
    }
  }
  if(S.elapsed>=S.nextRangedAt){
    S.nextRangedAt=S.elapsed+360;
    const reds=S.mobs.filter(m=>m.team==="red"&&!m.dead);
    for(const unit of S.mobs){
      if(unit.dead||unit.team!=="blue"||unit.kind!=="marksman") continue;
      if(S.bossPhase&&S.boss)continue;
      let target=null,best=unit.range*unit.range;
      for(const enemy of reds){
        const dx=enemy.x-unit.x,dy=enemy.y-unit.y,d=dx*dx+dy*dy;
        if(d<best){best=d;target=enemy;}
      }
      if(target){
        target.hp-=unit.damage;
        particle((unit.x+target.x)/2,(unit.y+target.y)/2,"#ffe28b",2,1.4);
        if(target.hp<=0&&!target.dead){target.dead=true;S.kills++;particle(target.x,target.y,"#ff7187",7,2.8);}
      }
    }
  }
  S.mobs=S.mobs.filter(m=>!m.dead);
  S.crowd=S.mobs.filter(m=>m.team==="blue"&&!m.dead).length;
}
function drawBackground(t) {
  const bg=ctx.createLinearGradient(0,0,0,H);
  bg.addColorStop(0,"#102d43");bg.addColorStop(.48,"#0a1e30");bg.addColorStop(1,"#071522");
  ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);
  const glow=ctx.createRadialGradient(360,580,20,360,580,620);
  glow.addColorStop(0,"rgba(38,150,178,.18)");glow.addColorStop(1,"rgba(3,14,24,0)");
  ctx.fillStyle=glow;ctx.fillRect(0,0,W,H);
  ctx.save();
  for(let i=0;i<24;i++){
    const y=((i*83+(t*.025)%83)+130)%1120+100;
    ctx.strokeStyle="rgba(125,190,205,.07)";ctx.lineWidth=2;
    ctx.beginPath();ctx.moveTo(32,y);ctx.lineTo(688,y);ctx.stroke();
  }
  for(let x=45;x<720;x+=84){ctx.fillStyle="rgba(118,178,190,.045)";ctx.fillRect(x,160,2,950);}
  ctx.restore();
  // Side rails and illuminated lane edges.
  const rail=ctx.createLinearGradient(0,0,720,0);
  rail.addColorStop(0,"rgba(41,210,222,.0)");rail.addColorStop(.08,"rgba(41,210,222,.34)");
  rail.addColorStop(.92,"rgba(41,210,222,.34)");rail.addColorStop(1,"rgba(41,210,222,0)");
  ctx.fillStyle=rail;ctx.fillRect(0,150,720,970);
  ctx.fillStyle="#102e40";ctx.fillRect(0,150,18,970);ctx.fillRect(702,150,18,970);
}
function drawFortress(t) {
  ctx.save();ctx.shadowColor="rgba(255,83,115,.35)";ctx.shadowBlur=28;
  const g=ctx.createLinearGradient(0,32,0,160);g.addColorStop(0,"#ff8b89");g.addColorStop(1,"#9d3454");
  rounded(190,34,340,112,26);ctx.fillStyle=g;ctx.fill();
  // Readable silhouettes: long-neck beer bottle, square vodka bottle, sparkling-wine bottle.
  const bottles=[
    {x:244,y:57,type:"beer"},{x:302,y:48,type:"vodka"},{x:360,y:57,type:"champagne"},{x:418,y:48,type:"beer"},{x:476,y:57,type:"vodka"}
  ];
  for(const b of bottles){
    ctx.save();ctx.translate(b.x,b.y);
    if(b.type==="beer"){
      ctx.fillStyle="#9b581d";ctx.strokeStyle="#f1c66b";ctx.lineWidth=2;
      ctx.beginPath();ctx.moveTo(-10,-13);ctx.lineTo(-10,-27);ctx.lineTo(-6,-33);ctx.lineTo(-6,-45);ctx.lineTo(6,-45);ctx.lineTo(6,-33);ctx.lineTo(10,-27);ctx.lineTo(10,-13);ctx.lineTo(12,21);ctx.quadraticCurveTo(0,28,-12,21);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#e7c05b";ctx.fillRect(-5,-48,10,5);ctx.fillStyle="#f3d87c";rounded(-9,-4,18,15,2);ctx.fill();ctx.fillStyle="#503315";ctx.font="900 7px system-ui";ctx.textAlign="center";ctx.fillText("BEER",0,6);
    }else if(b.type==="champagne"){
      ctx.fillStyle="#b9a04d";ctx.strokeStyle="#f7e8a7";ctx.lineWidth=2;
      ctx.beginPath();ctx.moveTo(-8,-15);ctx.lineTo(-9,-28);ctx.lineTo(-5,-34);ctx.lineTo(-5,-46);ctx.lineTo(5,-46);ctx.lineTo(5,-34);ctx.lineTo(9,-28);ctx.lineTo(8,-15);ctx.lineTo(12,20);ctx.quadraticCurveTo(0,28,-12,20);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#f2df9a";ctx.fillRect(-5,-52,10,7);ctx.fillStyle="#e9d47e";ctx.fillRect(-6,-46,12,5);ctx.fillStyle="#f8eab9";rounded(-9,-3,18,14,2);ctx.fill();ctx.fillStyle="#544321";ctx.font="900 6px system-ui";ctx.textAlign="center";ctx.fillText("BRUT",0,6);
    }else{
      ctx.fillStyle="#dce8ed";ctx.strokeStyle="#fff";ctx.lineWidth=2;
      ctx.beginPath();ctx.moveTo(-11,-12);ctx.lineTo(-11,-27);ctx.lineTo(-6,-34);ctx.lineTo(-6,-43);ctx.lineTo(6,-43);ctx.lineTo(6,-34);ctx.lineTo(11,-27);ctx.lineTo(11,-12);ctx.lineTo(13,20);ctx.quadraticCurveTo(0,28,-13,20);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#617f91";ctx.fillRect(-6,-49,12,6);ctx.fillStyle="#315b83";rounded(-10,-3,20,15,2);ctx.fill();ctx.fillStyle="#fff";ctx.font="900 6px system-ui";ctx.textAlign="center";ctx.fillText("VODKA",0,6);
    }
    ctx.restore();
  }
  ctx.shadowBlur=0;text("БАЗА АЛКОГОЛЬ",360,82,27,"#fff",900);text("СКЛАД БУТЫЛОК · ЦЕЛЬ ШТУРМА",360,119,12,"#ffd9df",800);
  bar(220,154,280,9,S.baseHP/S.baseMaxHP,"#52e3bd");ctx.restore();
}
function drawGate(g,t) {
  const good=g.type!=="div2", color=g.type==="div2"?"#ff7188":g.type==="shield"?"#7dffbd":g.type==="damage"?"#ffbd68":g.type==="speed"?"#c79aff":g.type==="size"?"#9dff8a":"#51e1ff";
  ctx.save();
  ctx.translate(g.x,g.y);
  ctx.shadowColor=color;ctx.shadowBlur=22+Math.sin(g.pulse)*4;
  const grad=ctx.createLinearGradient(0,-38,0,38);
  grad.addColorStop(0,good?"#175b77":"#702b47");
  grad.addColorStop(1,good?"#10354f":"#3f1e36");
  rounded(-g.w/2,-36,g.w,72,17);ctx.fillStyle=grad;ctx.fill();
  ctx.shadowBlur=0;ctx.lineWidth=3;ctx.strokeStyle=color;ctx.stroke();
  rounded(-g.w/2+10,-25,g.w-20,7,4);ctx.fillStyle="rgba(255,255,255,.16)";ctx.fill();
  const symbols={x2:"× 2",x3:"× 3",x5:"× 5",x10:"× 10",div2:"÷ 2",damage:"⚔",shield:"◇",speed:"»",size:"⬆"};
  const labels={x2:"ЕЩЁ БОЙЦЫ",x3:"ЕЩЁ БОЙЦЫ",x5:"РЕДКИЙ БОНУС",x10:"РЕДКИЙ БОНУС",div2:"ПОТЕРЯ БОЙЦОВ",damage:"УСИЛЕНИЕ УРОНА",shield:"ЩИТ ОТРЯДА",speed:"РЫВОК + УРОН",size:"ТЯЖЁЛЫЕ БОЙЦЫ"};
  text(symbols[g.type]||"★",0,-1,35,"#fff",900);
  text(labels[g.type]||(g.moving?"РЕДКИЙ БОНУС":"УСИЛЕНИЕ"),0,23,10,good?"#baf4ff":"#ffd0da",800);
  ctx.restore();
}
function drawBoss(){
  if(!S.boss)return;
  const b=S.boss;
  if(b.warning){
    const w=b.warning;ctx.save();
    ctx.fillStyle="rgba(255,66,100,.13)";ctx.strokeStyle="rgba(255,105,130,.9)";
    ctx.lineWidth=5;ctx.setLineDash([12,10]);
    if(w.kind==="dash"){
      ctx.beginPath();ctx.moveTo(w.fromX,w.fromY);ctx.lineTo(w.toX,w.toY);ctx.stroke();
      ctx.beginPath();ctx.arc(w.toX,w.toY,82,0,Math.PI*2);ctx.fill();ctx.stroke();
    }else{
      ctx.beginPath();ctx.arc(w.x,w.y,w.radius,0,Math.PI*2);ctx.fill();ctx.stroke();
    }
    ctx.setLineDash([]);ctx.restore();
  }
  if(b.type==="hunter"&&S.elapsed<(b.recoverUntil||0)){
    ctx.save();ctx.strokeStyle="rgba(111,245,255,.95)";ctx.lineWidth=6;
    ctx.beginPath();ctx.arc(b.x,b.y,b.radius+25,0,Math.PI*2);ctx.stroke();ctx.restore();
  }
  const colors={crusher:["#a64b37","#ffb06e"],hunter:["#762d68","#ff82c8"],devourer:["#493b86","#b9a2ff"]};
  const color=colors[b.type]||colors.crusher;
  ctx.save();ctx.translate(b.x,b.y);ctx.rotate(b.type==="hunter"?Math.sin(S.elapsed*.006)*.16:0);
  ctx.shadowColor=color[1];ctx.shadowBlur=34;
  ctx.fillStyle=b.flash>0?"#fff0c9":color[0];
  ctx.beginPath();
  if(b.type==="crusher"){
    for(let i=0;i<8;i++){const a=i*Math.PI/4-Math.PI/8,r=b.radius*(i%2?.91:1.12);const x=Math.cos(a)*r,y=Math.sin(a)*r;if(!i)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.closePath();
  }else if(b.type==="hunter"){
    ctx.moveTo(0,-b.radius*1.35);ctx.lineTo(b.radius*.8,-b.radius*.25);ctx.lineTo(b.radius*1.15,b.radius*.5);ctx.lineTo(0,b.radius*.92);ctx.lineTo(-b.radius*1.15,b.radius*.5);ctx.lineTo(-b.radius*.8,-b.radius*.25);ctx.closePath();
  }else{
    for(let i=0;i<10;i++){const a=i*Math.PI/5-Math.PI/2,r=b.radius*(i%2?.82:1.16),x=Math.cos(a)*r,y=Math.sin(a)*r;if(!i)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.closePath();
  }
  ctx.fill();ctx.shadowBlur=0;ctx.lineWidth=6;ctx.strokeStyle=color[1];ctx.stroke();
  ctx.fillStyle="#fff0d6";
  if(b.type==="crusher"){
    ctx.fillRect(-b.radius*.58,-8,b.radius*1.16,15);
    ctx.fillRect(-b.radius*.82,b.radius*.42,b.radius*1.64,13);
  }else if(b.type==="hunter"){
    ctx.beginPath();ctx.arc(0,-5,9,0,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.moveTo(-b.radius*.7,15);ctx.lineTo(0,30);ctx.lineTo(b.radius*.7,15);ctx.stroke();
  }else{
    ctx.beginPath();ctx.arc(0,0,b.radius*.48,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#211b45";ctx.beginPath();ctx.arc(0,0,b.radius*.31,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle="#e0d4ff";ctx.lineWidth=5;ctx.beginPath();ctx.arc(0,0,b.radius*.58,-.8,2.2);ctx.stroke();
  }
  const names={crusher:"РАЗРУШИТЕЛЬ",hunter:"ОХОТНИК",devourer:"ПОЖИРАТЕЛЬ"};
  text(names[b.type],0,-b.radius-24,14,"#fff0d8",950);
  ctx.restore();
}
function drawUnit(m,t) {
  const blue=m.team==="blue",bob=Math.sin(m.phase)*2.5;
  ctx.save();ctx.translate(m.x,m.y+bob);
  const scale=clamp(unitRadius(m)/15,.9,2.1);ctx.scale(scale,scale);
  ctx.fillStyle=blue?"rgba(51,195,255,.2)":"rgba(255,80,113,.2)";
  ctx.beginPath();ctx.ellipse(0,15,18,8,0,0,Math.PI*2);ctx.fill();
  if(!blue){
    // Three unmistakable bottle silhouettes: beer, vodka and champagne.
    const type=m.kind==="runner"?"beer":m.kind==="tank"?"champagne":"vodka";
    ctx.save();
    if(type==="beer"){
      ctx.fillStyle="#a65c19";ctx.strokeStyle="#f2c56c";ctx.lineWidth=1.8;
      ctx.beginPath();ctx.moveTo(-9,-12);ctx.lineTo(-10,-19);ctx.lineTo(-6,-24);ctx.lineTo(-6,-29);ctx.lineTo(6,-29);ctx.lineTo(6,-24);ctx.lineTo(10,-19);ctx.lineTo(9,-12);ctx.lineTo(10,17);ctx.quadraticCurveTo(0,22,-10,17);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#f4d36f";rounded(-8,-5,16,12,2);ctx.fill();
      ctx.fillStyle="#4a2d15";ctx.font="900 6px system-ui";ctx.textAlign="center";ctx.fillText("LAGER",0,3);
      ctx.fillStyle="#e9bd57";ctx.fillRect(-5,-32,10,4);
    }else if(type==="champagne"){
      ctx.fillStyle="#b7a04d";ctx.strokeStyle="#f5e4a0";ctx.lineWidth=1.8;
      ctx.beginPath();ctx.moveTo(-7,-15);ctx.lineTo(-8,-22);ctx.lineTo(-5,-27);ctx.lineTo(-5,-34);ctx.lineTo(5,-34);ctx.lineTo(5,-27);ctx.lineTo(8,-22);ctx.lineTo(7,-15);ctx.lineTo(10,15);ctx.quadraticCurveTo(0,22,-10,15);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#e5c76d";ctx.fillRect(-5,-36,10,8);ctx.fillStyle="#f2df9a";ctx.fillRect(-4,-43,8,7);
      ctx.fillStyle="#f6e8b6";rounded(-8,-3,16,11,2);ctx.fill();ctx.fillStyle="#514323";ctx.font="900 6px system-ui";ctx.textAlign="center";ctx.fillText("BRUT",0,4);
    }else{
      ctx.fillStyle="#dbe8ed";ctx.strokeStyle="#ffffff";ctx.lineWidth=1.8;
      ctx.beginPath();ctx.moveTo(-8,-13);ctx.lineTo(-9,-21);ctx.lineTo(-5,-27);ctx.lineTo(-5,-34);ctx.lineTo(5,-34);ctx.lineTo(5,-27);ctx.lineTo(9,-21);ctx.lineTo(8,-13);ctx.lineTo(10,16);ctx.quadraticCurveTo(0,21,-10,16);ctx.closePath();ctx.fill();ctx.stroke();
      ctx.fillStyle="#c7d2d8";ctx.fillRect(-5,-38,10,5);ctx.fillStyle="#526b7a";ctx.fillRect(-5,-43,10,5);
      ctx.fillStyle="#34618b";rounded(-8,-3,16,12,2);ctx.fill();ctx.fillStyle="#fff";ctx.font="900 5px system-ui";ctx.textAlign="center";ctx.fillText("VODKA",0,4);
    }
    ctx.restore();
    // Angry bottle-gang face: heavy brows, glowing eyes and a crooked snarl.
    ctx.fillStyle="#211923";ctx.beginPath();ctx.ellipse(-4,-10,2.4,3.2,0,0,Math.PI*2);ctx.ellipse(4,-10,2.4,3.2,0,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle="#211923";ctx.lineWidth=2.2;ctx.beginPath();ctx.moveTo(-8,-15);ctx.lineTo(-2,-13);ctx.moveTo(8,-15);ctx.lineTo(2,-13);ctx.stroke();
    ctx.fillStyle="#5a1725";ctx.beginPath();ctx.moveTo(-5,-1);ctx.lineTo(6,-3);ctx.lineTo(4,3);ctx.lineTo(-3,4);ctx.closePath();ctx.fill();
    ctx.fillStyle="#fff0d0";ctx.fillRect(-3,-2,2,3);ctx.fillRect(2,-3,2,3);
  }else if(m.kind==="marksman"){
    // Detailed medical syringe with needle, barrel, graduations and plunger.
    ctx.save();ctx.rotate(-.38);
    ctx.strokeStyle="#dce8ef";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(0,-31);ctx.lineTo(0,-40);ctx.stroke();
    ctx.fillStyle="#dce8ef";ctx.beginPath();ctx.moveTo(-2,-39);ctx.lineTo(0,-47);ctx.lineTo(2,-39);ctx.fill();
    rounded(-7,-29,14,39,4);ctx.fillStyle="#d8f6f0";ctx.fill();ctx.strokeStyle="#6a9c9b";ctx.lineWidth=1.5;ctx.stroke();
    ctx.fillStyle="#65c8b7";ctx.fillRect(-5,-23,10,23);
    ctx.strokeStyle="#416f70";ctx.lineWidth=1;for(let yy=-19;yy<0;yy+=6){ctx.beginPath();ctx.moveTo(3,yy);ctx.lineTo(6,yy);ctx.stroke();}
    ctx.fillStyle="#dce8ef";ctx.fillRect(-3,-34,6,5);ctx.fillRect(-11,-35,22,3);ctx.fillRect(-2,10,4,8);ctx.fillRect(-10,17,20,3);
    // Neon-green fluid, tiny stoner shades and a playful vapor curl.
    ctx.fillStyle="#69e6a2";ctx.fillRect(-5,-12,10,11);
    ctx.fillStyle="#142b35";rounded(-9,-25,8,5,2);ctx.fill();rounded(1,-25,8,5,2);ctx.fill();
    ctx.strokeStyle="#142b35";ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(-1,-23);ctx.lineTo(1,-23);ctx.stroke();
    ctx.strokeStyle="#9af5d0";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(8,-31);ctx.bezierCurveTo(17,-39,5,-43,12,-49);ctx.stroke();
    ctx.restore();
  }else if(m.kind==="heavy"){
    // Resinous hashish brick with bevelled edges, pressed texture and gold flecks.
    ctx.beginPath();ctx.moveTo(-15,-12);ctx.lineTo(-10,-20);ctx.lineTo(8,-22);ctx.lineTo(16,-13);ctx.lineTo(15,9);ctx.lineTo(8,16);ctx.lineTo(-12,14);ctx.lineTo(-17,5);ctx.closePath();
    const stone=ctx.createLinearGradient(-14,-18,14,16);stone.addColorStop(0,"#c49a62");stone.addColorStop(.45,"#806044");stone.addColorStop(1,"#493322");ctx.fillStyle=stone;ctx.fill();ctx.strokeStyle="#e0bd85";ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle="rgba(238,204,139,.55)";ctx.beginPath();ctx.moveTo(-8,-12);ctx.lineTo(5,-17);ctx.lineTo(11,-10);ctx.lineTo(-3,-5);ctx.closePath();ctx.fill();
    for(let i=0;i<18;i++){ctx.fillStyle=i%2?"rgba(35,24,16,.48)":"rgba(241,206,140,.62)";ctx.beginPath();ctx.arc(Math.sin(i*8)*12,Math.cos(i*5)*10,1.5,0,Math.PI*2);ctx.fill();}
    // Pressed resin stamp and cracked, crumbly edge.
    ctx.strokeStyle="#d8b77c";ctx.lineWidth=1.8;ctx.beginPath();ctx.moveTo(-5,-5);ctx.lineTo(0,-12);ctx.lineTo(6,-5);ctx.lineTo(4,3);ctx.lineTo(-4,3);ctx.closePath();ctx.stroke();
    ctx.fillStyle="#e0c58e";ctx.font="900 7px system-ui";ctx.textAlign="center";ctx.fillText("H",0,1);
  }else{
    // Hand-rolled cannabis joint: tapered paper, twisted end and glowing tip.
    ctx.save();ctx.rotate(-.58);
    ctx.fillStyle="#e9dfc5";ctx.strokeStyle="#b7a98c";ctx.lineWidth=1.3;
    ctx.beginPath();ctx.moveTo(-4,-20);ctx.lineTo(4,-20);ctx.lineTo(5,14);ctx.lineTo(0,20);ctx.lineTo(-5,14);ctx.closePath();ctx.fill();ctx.stroke();
    ctx.fillStyle="#c58b4d";ctx.fillRect(-4,10,8,5);
    ctx.fillStyle="#ff5b28";ctx.beginPath();ctx.arc(0,18,3.5,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="rgba(255,180,90,.5)";ctx.beginPath();ctx.arc(0,18,6,0,Math.PI*2);ctx.fill();
    ctx.restore();
  }
  if(blue&&(m.shield||0)>0){ctx.strokeStyle="rgba(125,255,205,.9)";ctx.lineWidth=2;ctx.beginPath();ctx.arc(0,0,22,0,Math.PI*2);ctx.stroke();}
  if(m.hp>1){rounded(-12,-29,24,5,3);ctx.fillStyle="rgba(0,0,0,.4)";ctx.fill();rounded(-12,-29,24*(m.hp/(m.maxHp||3)),5,3);ctx.fillStyle=blue?"#8ff5d0":"#ffe19b";ctx.fill();}
  ctx.restore();
}
function drawCannon(t) {
  const x=S.cannonX,y=H-140,cannon=S.user?.selected_cannon||"standard";
  ctx.save();ctx.translate(x,y);
  ctx.fillStyle="rgba(39,180,225,.16)";ctx.beginPath();ctx.ellipse(0,43,86,24,0,0,Math.PI*2);ctx.fill();
  if(cannon==="standard"){
    // Full, symmetrical seven-point cannabis leaf, spread like a Canadian maple silhouette.
    ctx.shadowColor="rgba(77,222,102,.6)";ctx.shadowBlur=15;
    ctx.fillStyle="#36a852";ctx.strokeStyle="#b9ef9a";ctx.lineWidth=2.2;
    const tips=[[0,-88],[-12,-69],[-31,-82],[-29,-57],[-55,-66],[-45,-42],[-72,-38],[-51,-18],[-68,-4],[-39,-2],[-45,25],[-20,14],[-9,42],[0,24],[9,42],[20,14],[45,25],[39,-2],[68,-4],[51,-18],[72,-38],[45,-42],[55,-66],[29,-57],[31,-82],[12,-69]];
    ctx.beginPath();ctx.moveTo(0,36);ctx.lineTo(...tips[0]);
    for(let i=1;i<tips.length;i++)ctx.lineTo(...tips[i]);
    ctx.lineTo(0,36);ctx.closePath();ctx.fill();ctx.stroke();
    ctx.shadowBlur=0;ctx.strokeStyle="#d8f5b5";ctx.lineWidth=2.5;ctx.beginPath();
    ctx.moveTo(0,30);ctx.lineTo(0,-79);
    for(const side of [-1,1]){ctx.moveTo(0,-10);ctx.lineTo(side*48,-48);ctx.moveTo(0,-3);ctx.lineTo(side*62,-30);ctx.moveTo(0,10);ctx.lineTo(side*38,4);ctx.moveTo(0,20);ctx.lineTo(side*22,29);}
    ctx.stroke();
  }else if(cannon==="assault"){
    // Large resin/hashish stone weapon.
    const g=ctx.createLinearGradient(-45,-60,45,45);g.addColorStop(0,"#c69a62");g.addColorStop(.5,"#866044");g.addColorStop(1,"#493321");
    ctx.fillStyle=g;ctx.strokeStyle="#dfbd87";ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(-48,25);ctx.lineTo(-42,-33);ctx.lineTo(-19,-56);ctx.lineTo(31,-50);ctx.lineTo(49,-19);ctx.lineTo(43,35);ctx.lineTo(18,49);ctx.lineTo(-34,43);ctx.closePath();ctx.fill();ctx.stroke();
    ctx.fillStyle="rgba(245,207,137,.55)";ctx.beginPath();ctx.moveTo(-27,-27);ctx.lineTo(14,-43);ctx.lineTo(31,-20);ctx.lineTo(-8,-9);ctx.closePath();ctx.fill();
    for(let i=0;i<22;i++){ctx.fillStyle=i%2?"rgba(38,25,15,.35)":"rgba(240,202,130,.5)";ctx.beginPath();ctx.arc(Math.sin(i*7)*35,Math.cos(i*4)*32,2,0,Math.PI*2);ctx.fill();}
  }else if(cannon==="rapid"){
    // Oversized joint-shaped rapid cannon.
    ctx.save();ctx.rotate(-.12);rounded(-18,-72,36,112,13);ctx.fillStyle="#e9dfc5";ctx.fill();ctx.strokeStyle="#b7a98c";ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle="#c58b4d";ctx.fillRect(-18,17,36,16);ctx.fillStyle="#ff6a30";ctx.beginPath();ctx.arc(0,33,8,0,Math.PI*2);ctx.fill();ctx.restore();
  }else if(cannon==="siege"){
    // Heavy pressed-resin slab with a reinforced firing barrel.
    ctx.fillStyle="#76543a";ctx.strokeStyle="#d5b17b";ctx.lineWidth=4;rounded(-54,-38,108,85,18);ctx.fill();ctx.stroke();
    ctx.fillStyle="#b88a55";rounded(-21,-83,42,58,12);ctx.fill();ctx.stroke();
    ctx.fillStyle="#3e2a1c";ctx.beginPath();ctx.arc(0,-60,11,0,Math.PI*2);ctx.fill();
    for(let i=0;i<12;i++){ctx.fillStyle="rgba(239,201,133,.4)";ctx.beginPath();ctx.arc(Math.sin(i*9)*39,Math.cos(i*5)*27,2,0,Math.PI*2);ctx.fill();}
  }else{
    // Bastion: fortified cannabis flower bud.
    ctx.fillStyle="#397b48";ctx.strokeStyle="#b7e29b";ctx.lineWidth=3;
    for(let i=0;i<9;i++){const a=i*Math.PI*2/9;ctx.beginPath();ctx.ellipse(Math.cos(a)*15,Math.sin(a)*16-10,15,28,a,0,Math.PI*2);ctx.fill();ctx.stroke();}
    ctx.fillStyle="#6dbb68";ctx.beginPath();ctx.arc(0,-10,19,0,Math.PI*2);ctx.fill();
    for(let i=0;i<22;i++){ctx.fillStyle="#e0d68b";ctx.beginPath();ctx.arc(Math.sin(i*7)*25,Math.cos(i*3)*28-10,1.5,0,Math.PI*2);ctx.fill();}
  }
  ctx.fillStyle="rgba(20,30,30,.75)";ctx.beginPath();ctx.ellipse(0,45,57,14,0,0,Math.PI*2);ctx.fill();
  ctx.restore();
}
function drawHud() {
  panel(20,178,178,76,18);
  panel(20,42,150,50,14,"rgba(7,19,34,.88)","rgba(255,215,105,.35)");
  text("🪙 "+(S.user?.coins||0),95,67,18,"#ffe39b",900);
  text("ВРАЖЕСКАЯ БАЗА",109,199,13,"#b8d7e5",800);
  text(S.bossPhase?"РАЗРУШЕНА":Math.ceil(S.baseHP)+" / "+S.baseMaxHP,109,225,S.bossPhase?16:22,"#fff",900);
  if(!S.bossPhase)bar(36,240,146,5,S.baseHP/S.baseMaxHP,"#4be0bc");
  panel(522,178,178,76,18);text("НАША КРЕПОСТЬ",611,199,13,"#b8d7e5",800);text(Math.ceil(S.cannonHP)+" / "+S.cannonMaxHP,611,225,22,"#fff",900);bar(538,240,146,5,S.cannonHP/S.cannonMaxHP,"#4bd9ff");
  panel(220,174,280,50,16,"rgba(7,19,34,.9)","rgba(123,209,235,.25)");
  text(S.bossPhase?"БОСС-РАУНД · ЭТАП "+S.level:"ЭТАП "+S.level,360,199,S.bossPhase?14:17,"#fff",900);
  panel(24,270,672,56,16,"rgba(7,19,34,.72)","rgba(123,209,235,.13)");
  text("БОЙЦЫ  "+S.mobs.filter(m=>m.team==="blue"&&!m.dead).length,360,298,16,"#bfeeff",800);
  text("УБИЙСТВА  "+S.kills,600,298,16,"#ff9aaa",800);
  if(S.boss){
    panel(145,108,430,54,14,"rgba(62,23,37,.94)","rgba(255,116,132,.75)");
    const bossNames={crusher:"РАЗРУШИТЕЛЬ · УДАР ПО ПЛОЩАДИ",hunter:"ОХОТНИК · СКОРОСТНЫЕ РЫВКИ",devourer:"ПОЖИРАТЕЛЬ · ПОГЛОЩАЕТ БОЙЦОВ"};
    text(bossNames[S.boss.type]+" · "+Math.ceil(S.boss.timer/1000)+" СЕК",360,125,12,"#ffd1d8",900);
    bar(165,147,390,7,S.boss.hp/S.boss.maxHp,S.boss.flash>0?"#fff0c9":"#ff637f");
  }
  if(S.state==="playing") {
    panel(612,42,76,54,14,"rgba(7,19,34,.9)","rgba(123,209,235,.35)");
    text("Ⅱ",650,69,27,"#fff",900);
  }
}
function drawOverlay() {
  if(S.state==="menu"||S.state==="loading"){
    ctx.fillStyle="rgba(2,9,17,.67)";ctx.fillRect(0,0,W,H);
    panel(42,320,636,650,30,"rgba(8,28,47,.97)","rgba(85,221,244,.55)");
    text("CROWD",360,430,28,"#75eaff",900);
    text("GATES",360,484,66,"#fff",950);
    text("СОБЕРИ АРМИЮ. ПРОРВИСЬ К КРЕПОСТИ.",360,548,17,"#c6e8f1",800);
    panel(92,630,536,96,20,"#087e9d","#4fe6ff");
    const paused=(()=>{try{return !!localStorage.getItem("crowdGatesPausedV1");}catch(_){return false;}})();
    text(S.state==="loading"?"ПОДКЛЮЧАЕМСЯ...":S.runStarting?"ЗАПУСКАЕМ...":paused?"ВОЗОБНОВИТЬ БОЙ":"НАЧАТЬ ИГРУ",360,678,22,"#fff",900);
    text("Лучший результат: "+(S.user?.best_level||1)+" этапов · 🪙 "+(S.user?.coins||0),360,780,16,"#ffe3a2",800);
    panel(92,820,250,64,16,"rgba(255,255,255,.09)","rgba(130,210,235,.35)");
    text("ХАРАКТЕРИСТИКИ",217,852,14,"#dff8ff",850);
    panel(378,820,250,64,16,"rgba(255,255,255,.09)","rgba(255,211,113,.4)");
    text("МАГАЗИН ПУШЕК",503,852,14,"#ffe3a2",850);
    text("Удерживай экран, чтобы выпускать бойцов",360,915,13,"#8fb5c8",600);
  }
  if(S.state==="stats"){
    ctx.fillStyle="rgba(2,8,16,.9)";ctx.fillRect(0,0,W,H);
    panel(34,260,652,760,28,"rgba(8,28,47,.99)","rgba(85,221,244,.55)");
    const w=weaponStats(),c=w.cannon;
    text("ХАРАКТЕРИСТИКИ ПУШКИ",360,325,30,"#fff",950);
    text(c.name,360,375,20,"#7ceaff",900);
    const rows=[
      ["УРОН БОЙЦОВ","×"+w.damage.toFixed(2),"обычный "+(1*w.damage).toFixed(2)+" · снайпер "+(.8*w.damage).toFixed(2)+" · тяжёлый "+(1.55*w.damage).toFixed(2)],
      ["СКОРОСТРЕЛЬНОСТЬ",w.fire.toFixed(2)+" выстр./сек","с учётом всех усилений"],
      ["ПРОЧНОСТЬ КРЕПОСТИ",w.hp+" HP","с учётом брони пушки"],
      ["ПОСТОЯННОЕ УСИЛЕНИЕ УРОНА","ур. "+(S.user?.damage||1),"каждый уровень +25%"],
      ["СКОРОСТЬ ОГНЯ","ур. "+(S.user?.fire_rate||1),"улучшается после победы"],
      ["БРОНЯ КРЕПОСТИ","ур. "+(S.user?.cannon_hp||1),"каждый уровень +400 HP"],
      ["БОНУС ЗА БОССА",S.eliteBuff&&S.level<=S.eliteBuff.throughLevel?({overdrive:"Перегрузка",aegis:"Эгида",heavy:"Тяжёлый авангард"}[S.eliteBuff.type]||"Нет"):"НЕТ","временное усиление следующих этапов"]
    ];
    rows.forEach((r,i)=>{const y=410+i*68;panel(65,y,590,58,13,"rgba(255,255,255,.07)","rgba(170,220,240,.2)");text(r[0],85,y+19,12,"#bcd6e4",800,"left");text(r[1],625,y+20,16,"#fff",900,"right");text(r[2],85,y+43,10,"#83a9bd",650,"left");});
    panel(112,910,496,66,16,"#087e9d","#4fe6ff");text("НАЗАД",360,943,19,"#fff",900);
  }
  if(S.state==="shop"){
    ctx.fillStyle="rgba(2,8,16,.92)";ctx.fillRect(0,0,W,H);
    panel(30,205,660,820,26,"rgba(8,28,47,.99)","rgba(255,211,113,.55)");
    text("МАГАЗИН ПУШЕК",360,260,31,"#fff",950);
    text("ТВОИ МОНЕТЫ: "+(S.user?.coins||0)+" 🪙",360,305,19,"#ffe39b",900);
    const ids=["standard","assault","rapid","siege","bastion"];
    ids.forEach((id,i)=>{
      const item=CANNONS[id],owned=(S.user?.owned_cannons||["standard"]).includes(id),selected=(S.user?.selected_cannon||"standard")===id,y=350+i*112;
      panel(55,y,610,96,15,selected?"rgba(18,103,116,.42)":"rgba(255,255,255,.07)",selected?"#4fe6ff":"rgba(170,220,240,.22)");
      text(item.name,78,y+24,16,selected?"#8ff5ff":"#fff",900,"left");
      text(item.desc,78,y+54,12,"#bdd8e5",650,"left");
      text(owned?(selected?"ВЫБРАНА":"ВЫБРАТЬ"):(item.price+" 🪙"),625,y+48,13,owned?"#8ff5ff":"#ffe39b",900,"right");
    });
    text(S.shopError,360,925,13,"#ff9aaa",750);
    panel(112,950,496,58,16,"rgba(255,255,255,.08)","rgba(170,220,240,.25)");text("НАЗАД",360,979,18,"#fff",900);
  }
  if(S.state==="paused"){
    ctx.fillStyle="rgba(2,8,16,.82)";ctx.fillRect(0,0,W,H);
    panel(62,430,596,420,28,"rgba(8,28,47,.98)","rgba(85,221,244,.6)");
    text("ПАУЗА",360,500,42,"#fff",950);
    panel(112,570,496,82,18,"#087e9d","#4fe6ff");
    text("ПРОДОЛЖИТЬ",360,611,21,"#fff",900);
    panel(112,680,496,72,18,"rgba(255,255,255,.09)","rgba(160,220,240,.3)");
    text("В ГЛАВНОЕ МЕНЮ",360,716,18,"#dff8ff",900);
    text("Текущий раунд сохранён",360,800,15,"#b5d3df",600);
  }
  if(S.state==="lose"){
    ctx.fillStyle="rgba(2,8,16,.84)";ctx.fillRect(0,0,W,H);
    panel(34,300,652,700,30,"rgba(48,22,42,.99)","rgba(255,113,143,.72)");
    text("ПОРАЖЕНИЕ",360,370,43,"#fff",950);
    text("ЭТАП "+S.level+" · ОБОРОНА НЕ УДЕРЖАЛАСЬ",360,420,16,"#ffc0cd",800);
    text("ТВОЯ СТАТИСТИКА",360,475,19,"#fff",900);
    const stats=[
      {x:62,y:520,label:"ЭТАПОВ ПРОЙДЕНО",value:S.user?.wins||0},
      {x:370,y:520,label:"ЛИЧНЫЙ РЕКОРД",value:(S.user?.best_level||1)+" этап."},
      {x:62,y:640,label:"БОССОВ ПОБЕЖДЕНО",value:S.user?.bosses_defeated||0},
      {x:370,y:640,label:"УБИЙСТВ ВСЕГО",value:S.user?.total_kills||0},
      {x:62,y:760,label:"ЗАБЕГОВ",value:S.user?.total_runs||0},
      {x:370,y:760,label:"ПОРАЖЕНИЙ",value:S.user?.losses||0}
    ];
    for(const s of stats){
      panel(s.x,s.y,288,92,16,"rgba(255,255,255,.08)","rgba(200,232,245,.24)");
      text(s.label,s.x+144,s.y+29,13,"#c6dce8",800);
      text(String(s.value),s.x+144,s.y+65,25,"#fff",950);
    }
    const hint=S.finishPending?"СОХРАНЯЕМ РЕЗУЛЬТАТ...":S.finishError||"Новый забег начнётся с первого этапа";
    text(hint,360,895,14,"#e0edf4",700);
    panel(112,920,496,66,18,"#087e9d","#4fe6ff");
    text(S.finishError?"ПОВТОРИТЬ СОХРАНЕНИЕ":"ВЕРНУТЬСЯ В МЕНЮ",360,953, S.finishError?18:21,"#fff",900);
  }
  if(S.state==="bossReward"){
    ctx.fillStyle="rgba(2,8,16,.84)";ctx.fillRect(0,0,W,H);
    panel(34,300,652,700,30,"rgba(19,31,66,.99)","rgba(123,181,255,.8)");
    text("БОСС ПОВЕРЖЕН!",360,370,39,"#fff",950);
    text("ТЫ ЗАСЛУЖИЛ ОСОБУЮ НАГРАДУ",360,420,17,"#b9dcff",850);
    text("ВЫБЕРИ ОДИН БОНУС НА СЛЕДУЮЩИЕ 2 ЭТАПА",360,475,14,"#fff",850);
    const rewards=[
      {key:"overdrive",y:530,title:"ПЕРЕГРУЗКА",desc:"Отряд выпускается на 32% быстрее",detail:"Больше бойцов — сильнее натиск"},
      {key:"aegis",y:660,title:"ЭГИДА",desc:"Каждый новый боец получает щит",detail:"Щит поглощает одно попадание"},
      {key:"heavy",y:790,title:"ТЯЖЁЛЫЙ АВАНГАРД",desc:"Тяжёлые бойцы наносят +50% урона",detail:"Мощнее прорыв и бой с врагами"}
    ];
    for(const r of rewards){
      const chosen=S.bossRewardChoice===r.key;
      panel(70,r.y,580,108,18,chosen?"rgba(22,111,137,.55)":"rgba(255,255,255,.08)",chosen?"#5ceaff":"rgba(190,220,255,.28)");
      text(r.title,360,r.y+27,18,chosen?"#8ff5ff":"#fff",950);
      text(r.desc,360,r.y+57,14,"#d4e8f7",750);
      text(r.detail,360,r.y+83,12,"#91b5cc",650);
    }
    panel(112,925,496,66,18,S.bossRewardChoice?"#087e9d":"rgba(255,255,255,.08)",S.bossRewardChoice?"#4fe6ff":"rgba(200,232,245,.25)");
    text("ПОЛУЧИТЬ НАГРАДУ",360,958,20,S.bossRewardChoice?"#fff":"#91a8b8",900);
  }
  if(S.state==="win"){
    ctx.fillStyle="rgba(2,8,16,.78)";ctx.fillRect(0,0,W,H);
    panel(34,340,652,660,30,"rgba(9,53,57,.98)","rgba(93,245,206,.7)");
    text("ПОБЕДА!",360,405,43,"#fff",950);
    text("ВРАЖЕСКАЯ БАЗА УНИЧТОЖЕНА",360,457,17,"#a8f5de",800);
    text("ЭТАП ПРОЙДЕН",360,512,22,"#ffe09b",900);
    text("ЛУЧШИЙ РЕЗУЛЬТАТ: "+Math.max(S.user?.best_level||1,S.level)+" ЭТАПОВ",360,540,14,"#b9e8f4",800);
    text("РЕЙТИНГ +"+S.ratingGain,360,566,15,"#9be9ff",900);
    if(S.reward>0)text("БОНУС БОССА +"+S.reward,360,592,15,"#ffe09b",900);
    text("МОНЕТЫ +"+S.coinReward,360,610,14,"#ffe39b",900);
    text("ВЫБЕРИ ОДНО УСИЛЕНИЕ ДЛЯ СЛЕДУЮЩЕГО ЭТАПА",360,638,13,"#fff",900);
    const fireLevel=Math.max(1,S.user?.fire_rate||1);
    const fireNow=1000/fireDelayFor(fireLevel);
    const fireNext=1000/fireDelayFor(fireLevel+1);
    const cannonLevel=Math.max(1,S.user?.cannon_hp||1);
    const cannonNow=220+(cannonLevel-1)*20;
    const damageLevel=Math.max(1,S.user?.damage||1);
    const damageNow=1+(damageLevel-1)*.25;
    const cards=[
      {key:"speed",x:62,y:660,title:"СКОРОСТЬ ОГНЯ",desc:`Выстр./сек: ${fireNow.toFixed(1)} → ${fireNext.toFixed(1)}`},
      {key:"cannon",x:370,y:660,title:"БРОНЯ БАЗЫ",desc:`Прочность: ${cannonNow} → ${cannonNow+400} HP`},
      {key:"damage",x:216,y:772,title:"УРОН БОЙЦОВ",desc:`Множитель: ×${damageNow.toFixed(2)} → ×${(damageNow+.25).toFixed(2)}`}
    ];
    for(const c of cards){
      const chosen=S.selectedUpgrade===c.key;
      panel(c.x,c.y,288,94,17,chosen?"rgba(18,103,116,.42)":"rgba(255,255,255,.09)",chosen?"#4fe6ff":"rgba(200,232,245,.25)");
      text(c.title,c.x+144,c.y+27,15,chosen?"#8ff5ff":"#fff",900);
      text(c.desc,c.x+144,c.y+57,12,"#c0d9e5",650);
    }
    const hint=S.finishPending?"СОХРАНЯЕМ ПОБЕДУ И НАГРАДУ...":S.finishError||S.upgradeError||"Выбери усиление и нажми «ПРОДОЛЖИТЬ»";
    text(hint,360,870,13,"#e0edf4",700);
    panel(112,900,496,66,18,S.selectedUpgrade?"#087e9d":"rgba(255,255,255,.08)",S.selectedUpgrade?"#4fe6ff":"rgba(200,232,245,.25)");
    text(S.upgradeBusy?"ПРИМЕНЯЕМ УСИЛЕНИЕ...":"ПРОДОЛЖИТЬ",360,933,20,S.selectedUpgrade?"#fff":"#91a8b8",900);
  }
  if(S.toast && performance.now()<S.toastUntil){
    panel(120,340,480,54,15,"rgba(100,30,48,.95)","rgba(255,125,145,.5)");
    text(S.toast,360,367,16,"#fff",800);
  }
}
function draw(t) {
  ctx.save();
  if(S.shake>0){ctx.translate(rand(-S.shake,S.shake),rand(-S.shake,S.shake));S.shake=Math.max(0,S.shake-.6);}
  drawBackground(t);drawFortress(t);
  for(const g of S.gates) drawGate(g,t);
  if(S.boss)drawBoss();
  for(const m of S.mobs) drawUnit(m,t);
  for(let i=0;i<S.bossProjectiles.length;i++){
    const shot=S.bossProjectiles[i];ctx.save();ctx.shadowColor="#ffe08a";ctx.shadowBlur=12;
    ctx.fillStyle="#fff0a8";ctx.beginPath();ctx.arc(shot.x,shot.y,5,0,Math.PI*2);ctx.fill();ctx.restore();
  }
  for(let i=0;i<S.particles.length;i++){
    const p=S.particles[i];ctx.globalAlpha=clamp(p.life/p.max,0,1);ctx.fillStyle=p.color;
    ctx.beginPath();ctx.arc(p.x,p.y,p.size,0,Math.PI*2);ctx.fill();
  }
  ctx.globalAlpha=1;drawCannon(t);drawHud();ctx.restore();
  drawOverlay();
}
function pointerPoint(e) {
  const r=canvas.getBoundingClientRect();
  return {x:(e.clientX-r.left)/r.width*W,y:(e.clientY-r.top)/r.height*H};
}
function hit(x,y,c){return x>=c.x&&x<=c.x+288&&y>=c.y&&y<=c.y+94;}
function savePausedGame(){
  try{
    const snapshot={level:S.level,runId:S.runId,elapsed:S.elapsed,lastShot:S.lastShot,lastWave:S.lastWave,
      nextGateId:S.nextGateId,spawnIndex:S.spawnIndex,enemyWaveIndex:S.enemyWaveIndex,nextRangedAt:S.nextRangedAt,
       nextGateAt:S.nextGateAt,nextGateRow:S.nextGateRow,
      cannonX:S.cannonX,baseHP:S.baseHP,baseMaxHP:S.baseMaxHP,cannonHP:S.cannonHP,cannonMaxHP:S.cannonMaxHP,
      kills:S.kills,mobs:S.mobs.map(m=>({...m,passed:[...(m.passed||[])]})),gates:S.gates,particles:S.particles,bossProjectiles:S.bossProjectiles,
      rating:S.rating,boss:S.boss,bossEligible:S.bossEligible,bossSpawned:S.bossSpawned,bossDefeated:S.bossDefeated,bossPhase:S.bossPhase,eliteBuff:S.eliteBuff};
    localStorage.setItem("crowdGatesPausedV1",JSON.stringify(snapshot));
  }catch(e){console.warn("Pause save failed",e);}
}
function restorePausedGame(){
  try{
    const raw=localStorage.getItem("crowdGatesPausedV1");if(!raw)return false;
    const p=JSON.parse(raw);if(!p.runId)return false;
    Object.assign(S,p);S.nextGateAt=Number.isFinite(p.nextGateAt)?p.nextGateAt:S.elapsed+10500;S.nextGateRow=Number.isFinite(p.nextGateRow)?p.nextGateRow:2;
    S.mobs=(p.mobs||[]).map(m=>({...m,passed:new Set(m.passed||[])}));
    S.gates=p.gates||[];S.particles=p.particles||[];S.bossProjectiles=p.bossProjectiles||[];S.state="paused";S.dragging=false;return true;
  }catch(e){console.warn("Pause restore failed",e);return false;}
}
function clearPausedGame(){try{localStorage.removeItem("crowdGatesPausedV1");}catch(_){}}
function pauseGame(){if(S.state!=="playing")return;S.state="paused";S.dragging=false;savePausedGame();}
function resumeGame(){if(S.state!=="paused")return;S.state="playing";S.lastFrame=performance.now();clearPausedGame();}

canvas.addEventListener("pointerdown",async e=>{
  e.preventDefault();canvas.setPointerCapture?.(e.pointerId);
  const p=pointerPoint(e);
  if(S.state==="loading") return;
  if(S.state==="menu"){
    if(p.y>=615&&p.y<=740){
      if(restorePausedGame()){resumeGame();return;}
      reset(S.user?.level||S.level);S.state="ready";S.dragging=false;
      if(!S.runStarting)startRun();return;
    }
    if(p.y>=810&&p.y<=890){S.state=p.x<360?"stats":"shop";S.shopError="";return;}
    return;
  }
  if(S.state==="stats"){if(p.y>=900&&p.y<=990)S.state="menu";return;}
  if(S.state==="shop"){
    if(p.y>=950&&p.y<=1020){S.state="menu";return;}
    if(p.y>=350&&p.y<910){
      const index=Math.floor((p.y-350)/112),id=["standard","assault","rapid","siege","bastion"][index];
      if(id&&!S.shopBusy){
        S.shopBusy=true;S.shopError="";
        api("/api/shop/select",{cannon_id:id}).then(r=>{S.user=r.user;S.shopError="";}).catch(e=>{S.shopError=e.message||"Не удалось купить пушку";}).finally(()=>S.shopBusy=false);
      }
    }
    return;
  }
  if(S.state==="paused"){
    if(p.y>=560&&p.y<=660){resumeGame();return;}
    if(p.y>=675&&p.y<=760){S.state="menu";S.dragging=false;savePausedGame();return;}
    return;
  }
  if(S.state==="ready"){
    S.dragging=true;
    if(!S.runStarting) startRun();
    return;
  }
  if(S.state==="playing"){
    if(p.x>=600&&p.x<=710&&p.y>=30&&p.y<=112){pauseGame();return;}
    S.cannonX=clamp(p.x,60,W-60);S.dragging=true;return;
  }
  S.cannonX=clamp(p.x,60,W-60);
  if(S.state==="lose"){
    if(S.finishPending) return;
    if(p.x>=90&&p.x<=630&&p.y>=910&&p.y<=995){
      if(S.finishError){await finish(false);if(S.finishError)return;}
      clearPausedGame();S.state="menu";S.dragging=false;S.runStarting=false;
    }
    return;
  }
  if(S.state==="bossReward"){
    const rewards=[{key:"overdrive",y:530},{key:"aegis",y:660},{key:"heavy",y:790}];
    const chosen=rewards.find(r=>p.x>=70&&p.x<=650&&p.y>=r.y&&p.y<=r.y+108);
    if(chosen){S.bossRewardChoice=chosen.key;return;}
    if(p.x>=90&&p.x<=630&&p.y>=915&&p.y<=1000&&S.bossRewardChoice){
      completeStage(true);return;
    }
    return;
  }
  if(S.state==="win"){
    if(S.upgradeBusy)return;
    const cards=[{key:"speed",x:62,y:660},{key:"cannon",x:370,y:660},{key:"damage",x:216,y:772}];
    const chosen=cards.find(v=>hit(p.x,p.y,v));
    if(chosen){
      // If the server committed a choice but the response was lost, only retry that same choice.
      if(S.pendingUpgradeChoice&&S.pendingUpgradeChoice!==chosen.key)return;
      S.selectedUpgrade=chosen.key;S.upgradeError="";return;
    }
    if(p.x>=90&&p.x<=630&&p.y>=895&&p.y<=980&&S.selectedUpgrade){
      S.pendingUpgradeChoice=S.selectedUpgrade;
      if(S.finishPending)return;
      if(S.finishError){await finish(true);return;}
      await applyUpgrade(S.selectedUpgrade);
    }
  }
},{passive:false});
canvas.addEventListener("pointermove",e=>{
  if(!S.dragging)return;
  const p=pointerPoint(e);S.cannonX=clamp(p.x,60,W-60);e.preventDefault();
},{passive:false});
canvas.addEventListener("pointerup",()=>S.dragging=false);
canvas.addEventListener("pointercancel",()=>S.dragging=false);

function loop(t){
  const dt=Math.min(48,t-S.lastFrame);S.lastFrame=t;
  update(dt);draw(t);requestAnimationFrame(loop);
}
(async()=>{
  try{
    const r=await api("/api/auth",{});
    S.user=r.user;S.rating=r.user.rating||0;
    reset(r.user.level||1);S.state="menu";
    if(restorePausedGame()) S.state="paused";
  }catch(e){
    console.error("Crowd Gates auth:",e);
    S.state="menu";S.toast="Открой игру через кнопку бота";S.toastUntil=performance.now()+4000;
  }
  document.addEventListener("visibilitychange",()=>{
  if(document.hidden&&S.state==="playing")pauseGame();
});
window.addEventListener("pagehide",()=>{if(S.state==="playing")pauseGame();});
requestAnimationFrame(loop);
})();
})();