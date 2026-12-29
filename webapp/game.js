const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();
tg.setHeaderColor?.("#0e0f14");
tg.setBackgroundColor?.("#0e0f14");
tg.disableVerticalSwipes?.();

const W = 720, H = 1280;
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");

const dpr = Math.min(window.devicePixelRatio || 1, 3);
canvas.width = W * dpr;
canvas.height = H * dpr;
ctx.scale(dpr, dpr);

function getGameViewport() {
  const visual = window.visualViewport;
  // On iOS Telegram can briefly report a stable viewport taller than the
  // actual WKWebView content area. Use the smallest valid measurement so the
  // 720x1280 canvas can never extend underneath Telegram's own top bar.
  const widths = [
    Number(tg.viewportWidth),
    visual?.width,
    window.innerWidth,
    document.documentElement.clientWidth
  ].filter(v => Number.isFinite(v) && v > 0);
  const heights = [
    Number(tg.viewportStableHeight),
    Number(tg.viewportHeight),
    visual?.height,
    window.innerHeight,
    document.documentElement.clientHeight
  ].filter(v => Number.isFinite(v) && v > 0);
  return {
    width: Math.max(1, Math.min(...widths)),
    height: Math.max(1, Math.min(...heights))
  };
}

function resize() {
  const viewport = getGameViewport();
  document.documentElement.style.setProperty("--tg-viewport-height", viewport.height + "px");
  const s = Math.min(viewport.width / W, viewport.height / H);
  canvas.style.width = (W * s) + "px";
  canvas.style.height = (H * s) + "px";
}

resize();
window.addEventListener("resize", resize);
window.addEventListener("orientationchange", () => setTimeout(resize, 150));
window.visualViewport?.addEventListener("resize", resize);
tg.onEvent?.("viewportChanged", resize);
tg.onEvent?.("safeAreaChanged", resize);
tg.onEvent?.("contentSafeAreaChanged", resize);
// Telegram reports the final stable viewport after its expand animation.
setTimeout(resize, 150);
setTimeout(resize, 450);

const S = {
  state: "ready", // ready | playing | win | lose
  cannonX: W / 2,
  mobs: [],
  gates: [],
  baseHP: 120,
  baseMaxHP: 120,
  playerHP: 100,
  coins: 0,
  level: 1,
  crowd: 15,
  maxCrowd: 15,
  elapsed: 0,
  lastShot: 0,
  lastRed: 0,
  redRate: 1500,
  reward: 0,
  kills: 0,
  user: null,
  nextGateId: 1,
  ratingGain: 0,
  reason: "",
  dragging: false,
  runId: null,
  runStarting: false,
  finishPending: false,
  finishSubmitted: false,
  finishError: false,
  upgradeBusy: false,
  upgradeError: "",
  lastT: performance.now(),
};

const API = location.origin;

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body !== undefined ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Init-Data": tg.initData || "",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

function randType(level) {
  const r = Math.random();

  // В начале чаще даём положительные ворота, чтобы игрок освоил управление.
  if (level < 3) return r < 0.75 ? "x2" : "div2";
  if (level < 6) {
    if (r < 0.42) return "x2";
    if (r < 0.68) return "x3";
    return "div2";
  }
  if (r < 0.38) return "x2";
  if (r < 0.68) return "x3";
  return "div2";
}

function makeGate(x, y) {
  return {
    id: S.nextGateId++,
    x,
    y,
    w: 190,
    h: 32,
    type: randType(S.level),
    divCounter: 0,
  };
}

function makeInitialGates() {
  const arr = [];
  const ys = [180, 440, 700, 960];
  for (const y of ys) {
    const left = makeGate(W * 0.28, y);
    const right = makeGate(W * 0.72, y);

    // На каждом ряду есть хотя бы один путь к увеличению толпы.
    const guaranteedBoost = Math.random() < 0.5 ? left : right;
    guaranteedBoost.type = S.level < 3 || Math.random() < 0.65 ? "x2" : "x3";

    arr.push(left, right);
    if (Math.random() < 0.35) {
      const bonus = makeGate(W * 0.50, y - 110);
      if (S.level < 3) bonus.type = "x2";
      arr.push(bonus);
    }
  }
  return arr;
}

function reset(level, startCount = 15) {
  S.level = level;
  S.gates = makeInitialGates();
  S.mobs = [];
  // Здоровье базы растёт плавно: уровни становятся длиннее,
  // но не превращаются в чрезмерно затяжные марафоны.
  S.baseHP = 120 + level * 13;
  S.baseMaxHP = S.baseHP;
  S.playerHP = 100 + Math.max(0, ((S.user?.cannon_hp || 1) - 1) * 20);
  S.kills = 0;
  // Постоянные улучшения игрока влияют на каждую новую попытку.
  S.crowd = startCount + Math.min(24, level * 2);
  S.maxCrowd = S.crowd;
  S.elapsed = 0;
  S.lastShot = 0;
  S.lastRed = 0;
  // Частота волн растёт постепенно и не опускается ниже 900 мс.
  S.redRate = Math.max(1000, 1850 - level * 45);
  S.reward = 0;
  S.ratingGain = 0;
  S.reason = "";
  S.runId = null;
  S.runStarting = false;
  S.finishPending = false;
  S.finishSubmitted = false;
  S.finishError = false;
  S.upgradeBusy = false;
  S.upgradeError = "";
  S.dragging = false;
  S.state = "ready";
}

function spawnBlue(x) {
  S.mobs.push({
    x,
    y: H - 85,
    team: "blue",
    speed: 7.5,
    damage: 1 + Math.max(0, (S.user?.damage || 1) - 1) * 0.25,
    passed: new Set(),
  });
}

function spawnRed(level) {
  // Число противников увеличивается раз в несколько уровней,
  // а скорость ограничена, чтобы поздняя игра оставалась честной.
  const n = Math.min(3, 1 + Math.floor(Math.max(0, level - 1) / 5));
  const redAlive = S.mobs.reduce(
    (count, mob) => count + (mob.team === "red" && !mob.dead ? 1 : 0),
    0
  );
  const room = Math.max(0, 36 - redAlive);
  const speed = Math.min(3.8, 2.0 + level * 0.045);

  for (let i = 0; i < Math.min(n, room); i++) {
    const roll = Math.random();
    const kind = roll < 0.16 ? "tank" : roll < 0.38 ? "runner" : "normal";
    S.mobs.push({
      x: 80 + Math.random() * (W - 160),
      y: 95,
      team: "red",
      kind,
      hp: kind === "tank" ? 2 : 1,
      speed: kind === "runner" ? Math.min(4.5, speed * 1.2) : kind === "tank" ? speed * 0.75 : speed,
    });
  }
}

function win() {
  if (S.state !== "playing") return;
  S.state = "win";
  S.dragging = false;
  finish(true);
}

function lose(reason) {
  if (S.state !== "playing") return;
  S.state = "lose";
  S.dragging = false;
  S.reason = reason || "Поражение";
  finish(false);
}

async function finish(winFlag) {
  if (S.finishSubmitted || !S.runId) return;
  S.finishSubmitted = true;
  S.finishPending = true;
  try {
    const r = await api("/api/run/finish", {
      run_id: S.runId,
      win: winFlag,
      kills: S.kills
    });
    S.user = r.user;
    S.coins = r.user.coins;
    S.reward = r.reward;
    S.ratingGain = r.rating_gain || 0;
  } catch (e) {
    S.finishError = true;
    console.error("Не удалось сохранить результат раунда:", e);
  } finally {
    S.finishPending = false;
  }
}

function update(dt) {
  const k = dt / 16.6667;
  const previousGateY = new Map(S.gates.map((gate) => [gate.id, gate.y]));

  // Ворота двигаются всегда
  for (const g of S.gates) {
    g.y += 1.35 * k;
  }

  // Переработка ушедших вниз ворот
  let minY = H;
  for (const g of S.gates) {
    if (g.y < minY) minY = g.y;
  }
  for (const g of S.gates) {
    if (g.y > H + 60) {
      g.y = minY - 360 - Math.random() * 160;
      minY = g.y;
      g.x = [W * 0.28, W * 0.50, W * 0.72][Math.floor(Math.random() * 3)];
      g.type = randType(S.level);
      g.divCounter = 0;
      g.id = S.nextGateId++;
    }
  }

  if (S.state !== "playing") return;

  S.elapsed += dt;

  // Стрельба ТОЛЬКО пока палец зажат
  const fireDelay = Math.max(70, 130 - Math.max(0, (S.user?.fire_rate || 1) - 1) * 8);
  if (S.dragging && S.crowd > 0 && S.mobs.length < 600 && S.elapsed - S.lastShot > fireDelay) {
    S.lastShot = S.elapsed;
    S.crowd -= 1;
    spawnBlue(S.cannonX);
  }

  // Спавн красных
  if (S.elapsed - S.lastRed > S.redRate) {
    S.lastRed = S.elapsed;
    spawnRed(S.level);
  }

  // Новые персонажи добавляем после обхода: иначе они могут обновиться дважды за кадр.
  const spawnedThisFrame = [];
  const mobsAtFrameStart = S.mobs.length;

  // Движение мобов и ворот
  for (let mobIndex = 0; mobIndex < mobsAtFrameStart; mobIndex++) {
    const m = S.mobs[mobIndex];
    if (m.dead) continue;

    if (m.team === "blue") {
      const prevY = m.y;
      m.y -= m.speed * k;

      // Пересечение ворот
      for (const g of S.gates) {
        if (m.passed.has(g.id)) continue;
        if (
          prevY > previousGateY.get(g.id) &&
          m.y <= g.y &&
          Math.abs(m.x - g.x) <= g.w / 2 + 12
        ) {
          m.passed.add(g.id);
          if (g.type === "x2") {
            spawnedThisFrame.push({
              ...m,
              x: Math.max(20, Math.min(W - 20, m.x + 18)),
              passed: new Set(m.passed),
            });
          } else if (g.type === "x3") {
            spawnedThisFrame.push({
              ...m,
              x: Math.max(20, Math.min(W - 20, m.x - 18)),
              passed: new Set(m.passed),
            });
            spawnedThisFrame.push({
              ...m,
              x: Math.max(20, Math.min(W - 20, m.x + 18)),
              passed: new Set(m.passed),
            });
          } else if (g.type === "div2") {
            // Реальное деление пополам: каждый второй исчезает
            // У каждого шлюза собственный счётчик: соседние ÷2
            // не должны влиять друг на друга.
            g.divCounter += 1;
            if (g.divCounter % 2 === 0) {
              m.dead = true;
            }
          }
        }
      }

      // Дошёл до базы
      if (m.y < 95) {
        m.dead = true;
        S.baseHP -= 2 * (m.damage || 1);
        if (S.baseHP <= 0) return win();
      }
    } else {
      m.y += m.speed * k;
      if (m.y > H - 65) {
        m.dead = true;
        S.playerHP -= 15;
        if (S.playerHP <= 0) return lose("Пушка уничтожена!");
      }
    }
  }

  // Применяем размножение после обновления исходной толпы.
  if (spawnedThisFrame.length) {
    const room = Math.max(0, 600 - S.mobs.length);
    S.mobs.push(...spawnedThisFrame.slice(0, room));
  }

  // Столкновения через пространственную сетку: вместо полного O(n²)-перебора
  // проверяем только соседние ячейки вокруг каждого персонажа.
  const collisionCellSize = 26;
  const collisionGrid = new Map();

  for (const a of S.mobs) {
    if (a.dead) continue;

    const cellX = Math.floor(a.x / collisionCellSize);
    const cellY = Math.floor(a.y / collisionCellSize);
    let collided = false;

    for (let ox = -1; ox <= 1 && !collided; ox++) {
      for (let oy = -1; oy <= 1 && !collided; oy++) {
        const bucket = collisionGrid.get(`${cellX + ox},${cellY + oy}`);
        if (!bucket) continue;

        for (const b of bucket) {
          if (b.dead || a.team === b.team) continue;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (dx * dx + dy * dy < 26 * 26) {
            const blueUnit = a.team === "blue" ? a : b;
            const redUnit = a.team === "red" ? a : b;
            blueUnit.dead = true;
            redUnit.hp = (redUnit.hp || 1) - (blueUnit.damage || 1);
            if (redUnit.hp <= 0) {
              redUnit.dead = true;
              S.kills += 1;
            }
            collided = true;
            break;
          }
        }
      }
    }

    if (!a.dead) {
      const key = `${cellX},${cellY}`;
      if (!collisionGrid.has(key)) collisionGrid.set(key, []);
      collisionGrid.get(key).push(a);
    }
  }

  S.mobs = S.mobs.filter((m) => !m.dead);

  // Если запас кончился и в воздухе нет синих — проигрыш
  const blueInAir = S.mobs.some((m) => m.team === "blue");
  if (S.crowd <= 0 && !blueInAir && S.state === "playing") {
    return lose("Толпа закончилась!");
  }
}

function drawRounded(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function upgradeCost(choice) {
  const u = S.user || {};
  const levels = {
    crowd: Math.max(1, Math.floor(((u.start_count || 10) - 10) / 3) + 1),
    speed: Math.max(1, u.fire_rate || 1),
    cannon: Math.max(1, u.cannon_hp || 1),
    damage: Math.max(1, u.damage || 1),
  };
  const base = { crowd: 10, speed: 15, cannon: 12, damage: 18 };
  return base[choice] * levels[choice];
}

function draw() {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#10213a");
  bg.addColorStop(0.55, "#0b172b");
  bg.addColorStop(1, "#07101e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const halo = ctx.createRadialGradient(W / 2, H * 0.48, 30, W / 2, H * 0.48, 650);
  halo.addColorStop(0, "rgba(42,122,190,0.18)");
  halo.addColorStop(1, "rgba(4,12,24,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = "rgba(143,196,242,0.055)";
  ctx.lineWidth = 1;
  for (let x = 30; x < W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 160; y < H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.restore();

  // База.
  const base = ctx.createLinearGradient(0, 8, 0, 88);
  base.addColorStop(0, "#ff7885"); base.addColorStop(1, "#a92849");
  ctx.save(); ctx.shadowColor = "rgba(255,67,103,0.4)"; ctx.shadowBlur = 22;
  ctx.fillStyle = base; drawRounded(W/2 - 150, 12, 300, 66, 20); ctx.fill();
  ctx.shadowBlur = 0; ctx.fillStyle = "#fff"; ctx.font = "900 25px system-ui"; ctx.textAlign = "center";
  ctx.fillText("БАЗА", W/2, 54); ctx.restore();

  // Ворота.
  for (const g of S.gates) {
    const div = g.type === "div2";
    const color = div ? "#ff5d78" : "#38caff";
    const x = g.x - g.w/2, y = g.y - g.h/2;
    ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 16;
    ctx.fillStyle = div ? "rgba(105,27,52,0.88)" : "rgba(13,75,119,0.88)";
    drawRounded(x, y, g.w, g.h, 14); ctx.fill();
    ctx.shadowBlur = 0; ctx.strokeStyle = color; ctx.lineWidth = 4;
    drawRounded(x, y, g.w, g.h, 14); ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.14)"; drawRounded(x+8, y+5, g.w-16, 4, 2); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = "900 25px system-ui"; ctx.textAlign = "center";
    ctx.shadowColor = color; ctx.shadowBlur = 9;
    ctx.fillText(g.type === "div2" ? "÷ 2" : g.type === "x2" ? "× 2" : "× 3", g.x, g.y+9);
    ctx.restore();
  }

  // Толпа и противники.
  for (const m of S.mobs) {
    const blue = m.team === "blue";
    const color = blue ? "#43caff" : m.kind === "tank" ? "#ffad54" : m.kind === "runner" ? "#ff4f9a" : "#ff5d72";
    ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 11;
    const grad = ctx.createRadialGradient(m.x-4, m.y-5, 1, m.x, m.y, 14);
    grad.addColorStop(0, "#fff"); grad.addColorStop(0.3, blue ? "#a5edff" : "#ffd0d8"); grad.addColorStop(1, color);
    ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(m.x, m.y, m.kind === "tank" ? 14 : 12, 0, Math.PI*2); ctx.fill();
    ctx.shadowBlur = 0; ctx.strokeStyle = "rgba(255,255,255,0.7)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(m.x, m.y, m.kind === "tank" ? 14 : 12, 0, Math.PI*2); ctx.stroke();
    if (!blue && m.kind === "tank" && m.hp > 1) {
      ctx.fillStyle = "#fff"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "center"; ctx.fillText(String(m.hp), m.x, m.y+4);
    }
    ctx.restore();
  }

  // Пушка.
  const cannon = ctx.createLinearGradient(0, H-115, 0, H-12);
  cannon.addColorStop(0, "#e5f7ff"); cannon.addColorStop(0.3, "#73a9c8"); cannon.addColorStop(1, "#263e5a");
  ctx.save(); ctx.shadowColor = "rgba(45,190,255,0.35)"; ctx.shadowBlur = 22;
  ctx.fillStyle = "rgba(45,190,255,0.12)"; ctx.beginPath(); ctx.ellipse(S.cannonX,H-20,78,18,0,0,Math.PI*2); ctx.fill();
  ctx.fillStyle = cannon; drawRounded(S.cannonX-43,H-83,86,69,18); ctx.fill();
  ctx.fillStyle = "#d9f6ff"; drawRounded(S.cannonX-17,H-112,34,48,11); ctx.fill();
  ctx.shadowBlur = 0; ctx.fillStyle = "#10243b"; drawRounded(S.cannonX-27,H-41,54,24,9); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.font = "900 20px system-ui"; ctx.textAlign = "center"; ctx.fillText(String(S.crowd),S.cannonX,H-23);
  ctx.restore();

  // Индикаторы здоровья.
  function bar(x, y, w, label, value, ratio, color) {
    ctx.save(); ctx.fillStyle = "rgba(5,14,28,0.84)"; drawRounded(x,y,w,68,16); ctx.fill();
    ctx.strokeStyle = "rgba(175,218,255,0.16)"; ctx.lineWidth = 2; drawRounded(x,y,w,68,16); ctx.stroke();
    ctx.textAlign = "left"; ctx.fillStyle = "rgba(225,240,255,0.72)"; ctx.font = "700 15px system-ui"; ctx.fillText(label,x+14,y+23);
    ctx.fillStyle = "#fff"; ctx.font = "900 21px system-ui"; ctx.fillText(value,x+14,y+49);
    ctx.fillStyle = "rgba(255,255,255,0.13)"; drawRounded(x+14,y+56,w-28,6,3); ctx.fill();
    ctx.fillStyle = color; drawRounded(x+14,y+56,(w-28)*Math.max(0,Math.min(1,ratio)),6,3); ctx.fill(); ctx.restore();
  }
  bar(18,96,210,"ЗДОРОВЬЕ БАЗЫ",Math.max(0,Math.ceil(S.baseHP))+" / "+S.baseMaxHP,S.baseHP/S.baseMaxHP,"#ff6378");
  bar(W-228,96,210,"ЗАЩИТА ПУШКИ",Math.max(0,Math.ceil(S.playerHP))+" / "+(100+Math.max(0,((S.user?.cannon_hp||1)-1)*20)),S.playerHP/(100+Math.max(0,((S.user?.cannon_hp||1)-1)*20)),"#42caff");

  ctx.fillStyle = "rgba(5,13,27,0.86)"; drawRounded(W/2-110,94,220,48,16); ctx.fill();
  ctx.strokeStyle = "rgba(163,210,255,0.2)"; drawRounded(W/2-145,94,290,48,16); ctx.stroke();
  ctx.fillStyle = "#f0f8ff"; ctx.font = "800 14px system-ui"; ctx.textAlign = "center";
  ctx.fillText("УР. "+S.level+"   •   "+S.coins+" ◈   •   "+(S.user?.rating||0)+" RP",W/2,124);

  if (S.state === "ready") {
    ctx.fillStyle = "rgba(2,7,17,0.76)"; ctx.fillRect(0,0,W,H);
    const card = ctx.createLinearGradient(0,H/2-155,0,H/2+155);
    card.addColorStop(0,"rgba(29,67,105,0.98)"); card.addColorStop(1,"rgba(9,24,45,0.99)");
    ctx.fillStyle = card; drawRounded(44,H/2-155,W-88,310,30); ctx.fill();
    ctx.strokeStyle = "rgba(105,211,255,0.55)"; ctx.lineWidth = 2; drawRounded(44,H/2-155,W-88,310,30); ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.font = "900 48px system-ui"; ctx.fillText("CROWD GATES",W/2,H/2-70);
    ctx.fillStyle = "#9ce8ff"; ctx.font = "800 24px system-ui"; ctx.fillText("СОБЕРИ СВОЮ АРМИЮ",W/2,H/2-18);
    ctx.fillStyle = S.reason ? "#ffb2bd" : "#dceaf8";
    ctx.font = "19px system-ui";
    ctx.fillText(S.reason || "Зажми экран и веди пушкой в стороны",W/2,H/2+35);
    ctx.fillStyle = "#087eae"; drawRounded(125,H/2+76,W-250,60,18); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = "900 22px system-ui"; ctx.fillText("КОСНИСЬ, ЧТОБЫ НАЧАТЬ",W/2,H/2+115);
  }

  if (S.state === "win" || S.state === "lose") {
    ctx.fillStyle = "rgba(2,7,17,0.84)"; ctx.fillRect(0,0,W,H);
    const won = S.state === "win";
    ctx.fillStyle = won ? "rgba(13,72,83,0.99)" : "rgba(82,25,46,0.99)";
    drawRounded(34,H/2-235,W-68,470,28); ctx.fill();
    ctx.strokeStyle = won ? "rgba(88,240,206,0.72)" : "rgba(255,111,135,0.72)";
    ctx.lineWidth = 2; drawRounded(34,H/2-235,W-68,470,28); ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.font = "900 43px system-ui"; ctx.fillText(won ? "ПОБЕДА!" : "ПОРАЖЕНИЕ",W/2,H/2-177);
    ctx.fillStyle = "#a9f5df"; ctx.font = "800 23px system-ui"; ctx.fillText("+"+S.reward+" МОНЕТ   •   +"+S.ratingGain+" РЕЙТИНГ",W/2,H/2-135);
    ctx.fillStyle = "#fff"; ctx.font = "800 22px system-ui"; ctx.fillText("ВЫБЕРИ УЛУЧШЕНИЕ",W/2,H/2-86);
    const cards = [
      ["БОЛЬШЕ БОЙЦОВ","+3 бойца • "+upgradeCost("crowd")+" ◈",70,H/2-60],
      ["БЫСТРЕЕ ОГОНЬ","−8 мс • "+upgradeCost("speed")+" ◈",370,H/2-60],
      ["КРЕПЧЕ ПУШКА","+20 HP • "+upgradeCost("cannon")+" ◈",70,H/2+28],
      ["СИЛЬНЕЕ БОЙЦЫ","+25% урона • "+upgradeCost("damage")+" ◈",370,H/2+28]
    ];
    for (const [title,desc,x,y] of cards) {
      ctx.fillStyle = "rgba(255,255,255,0.12)"; drawRounded(x,y,280,72,14); ctx.fill();
      ctx.strokeStyle = "rgba(190,230,255,0.34)"; drawRounded(x,y,280,72,14); ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.font = "800 17px system-ui"; ctx.fillText(title,x+140,y+27);
      ctx.fillStyle = "#bdd9e9"; ctx.font = "14px system-ui"; ctx.fillText(desc,x+140,y+51);
    }
    ctx.fillStyle = S.finishError ? "#ffb2bd" : "#e2eff8";
    ctx.font = "17px system-ui";
    const resultHint = S.finishPending ? "СОХРАНЯЕМ РЕЗУЛЬТАТ..." :
      S.finishError ? "Результат не сохранён. Коснись для повтора." :
      S.upgradeBusy ? "ПОКУПАЕМ УЛУЧШЕНИЕ..." :
      S.upgradeError ? S.upgradeError : "Коснись улучшения • вне карточек — дальше";
    ctx.fillText(resultHint,W/2,H/2+144);
  }
}
async function startRun() {
  if (S.runStarting || S.state !== "ready") return;
  S.runStarting = true;
  try {
    const r = await api("/api/run/start", {});
    S.runId = r.run_id;
    S.level = r.level || S.level;
    S.state = "playing";
  } catch (e) {
    console.error("Не удалось начать игровой раунд:", e);
    S.dragging = false;
    S.reason = "Не удалось подключиться к серверу. Проверь Telegram и попробуй снова.";
  } finally {
    S.runStarting = false;
  }
}

function loop(t) {
  const dt = Math.min(50, t - S.lastT);
  S.lastT = t;
  update(dt);
  draw();
  requestAnimationFrame(loop);
}

function setCannon(e) {
  const rect = canvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * W;
  S.cannonX = Math.max(60, Math.min(W - 60, x));
}

canvas.addEventListener(
  "pointerdown",
  async (e) => {
    canvas.setPointerCapture?.(e.pointerId);
    setCannon(e);

    if (S.state === "win" || S.state === "lose") {
      if (S.finishPending || S.upgradeBusy) {
        e.preventDefault();
        return;
      }
      if (S.finishError) {
        S.finishSubmitted = false;
        S.finishError = false;
        finish(S.state === "win");
        e.preventDefault();
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * W;
      const y = ((e.clientY - rect.top) / rect.height) * H;
      const choices = [
        { key: "crowd", x: 70, y: H/2 - 60 },
        { key: "speed", x: 370, y: H/2 - 60 },
        { key: "cannon", x: 70, y: H/2 + 28 },
        { key: "damage", x: 370, y: H/2 + 28 }
      ];
      const chosen = choices.find(c => x >= c.x && x <= c.x + 280 && y >= c.y && y <= c.y + 72);
      const nextLevel = S.state === "win" ? S.level + 1 : S.level;

      if (chosen) {
        S.upgradeBusy = true;
        S.upgradeError = "";
        try {
          const r = await api("/api/upgrade", { choice: chosen.key });
          S.user = r.user;
          S.coins = r.user.coins;
          reset(nextLevel, S.user.start_count || 10);
        } catch (err) {
          console.warn("Upgrade:", err);
          S.upgradeError = String(err.message || err).includes("not enough coins")
            ? "Не хватает монет для этого улучшения"
            : "Не удалось купить улучшение. Попробуй ещё раз.";
        } finally {
          S.upgradeBusy = false;
        }
      } else {
        reset(nextLevel, S.user?.start_count || 10);
      }
      e.preventDefault();
      return;
    }

    if (S.state === "ready") {
      if (S.runStarting) {
        e.preventDefault();
        return;
      }
      S.dragging = true;
      startRun();
    } else if (S.state === "playing") {
      S.dragging = true;
    }
    e.preventDefault();
  },
  { passive: false }
);

canvas.addEventListener(
  "pointermove",
  (e) => {
    if (!S.dragging) return;
    setCannon(e);
    e.preventDefault();
  },
  { passive: false }
);

canvas.addEventListener("pointerup", () => {
  S.dragging = false;
});
canvas.addEventListener("pointercancel", () => {
  S.dragging = false;
});

(async () => {
  try {
    const r = await api("/api/auth", {});
    S.user = r.user;
    S.coins = r.user.coins;
    reset(r.user.level, r.user.start_count || 15);
  } catch (e) {
    console.error(e);
    reset(1, 15);
  }
  requestAnimationFrame(loop);
})();