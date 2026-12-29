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

function resize() {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  canvas.style.width = (W * s) + "px";
  canvas.style.height = (H * s) + "px";
}
resize();
window.addEventListener("resize", resize);
window.addEventListener("orientationchange", () => setTimeout(resize, 100));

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

  // На первых уровнях учим базовой механике, затем понемногу добавляем ×3.
  if (level < 3) return r < 0.55 ? "x2" : "div2";
  if (r < 0.45) return "x2";
  if (r < 0.60) return "x3";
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
    arr.push(makeGate(W * 0.28, y));
    arr.push(makeGate(W * 0.72, y));
    if (Math.random() < 0.4) {
      arr.push(makeGate(W * 0.50, y - 110));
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
  S.baseHP = 120 + level * 15;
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
  S.redRate = Math.max(900, 1700 - level * 55);
  S.reward = 0;
  S.ratingGain = 0;
  S.reason = "";
  S.state = "ready";
}

function spawnBlue(x) {
  S.mobs.push({
    x,
    y: H - 85,
    team: "blue",
    speed: 7.5 + Math.max(0, (S.user?.damage || 1) - 1) * 0.35,
    passed: new Set(),
  });
}

function spawnRed(level) {
  // Число противников увеличивается раз в несколько уровней,
  // а скорость ограничена, чтобы поздняя игра оставалась честной.
  const n = Math.min(4, 1 + Math.floor(Math.max(0, level - 1) / 4));
  const redAlive = S.mobs.reduce(
    (count, mob) => count + (mob.team === "red" && !mob.dead ? 1 : 0),
    0
  );
  const room = Math.max(0, 45 - redAlive);
  const speed = Math.min(4.2, 2.2 + level * 0.055);

  for (let i = 0; i < Math.min(n, room); i++) {
    const roll = Math.random();
    const kind = roll < 0.16 ? "tank" : roll < 0.38 ? "runner" : "normal";
    S.mobs.push({
      x: 80 + Math.random() * (W - 160),
      y: 95,
      team: "red",
      kind,
      hp: kind === "tank" ? 2 : 1,
      speed: kind === "runner" ? speed * 1.45 : kind === "tank" ? speed * 0.72 : speed,
    });
  }
}

function win() {
  if (S.state !== "playing") return;
  S.state = "win";
  finish(true);
}

function lose(reason) {
  if (S.state !== "playing") return;
  S.state = "lose";
  S.reason = reason || "Поражение";
  finish(false);
}

async function finish(winFlag) {
  try {
    const r = await api("/api/run/finish", { win: winFlag, kills: S.kills, survived: Math.floor(S.elapsed / 1000) });
    S.user = r.user;
    S.coins = r.user.coins;
    S.reward = r.reward;
    S.ratingGain = r.rating_gain || 0;
  } catch (e) {
    console.error(e);
  }
}

function update(dt) {
  const k = dt / 16.6667;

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
  if (S.dragging && S.crowd > 0 && S.elapsed - S.lastShot > fireDelay) {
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
          prevY > g.y &&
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
        S.baseHP -= 2;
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
            redUnit.hp = (redUnit.hp || 1) - 1;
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

function draw() {
  ctx.fillStyle = "#14161e";
  ctx.fillRect(0, 0, W, H);

  // База
  ctx.fillStyle = "#e34b4b";
  drawRounded(W / 2 - 130, 0, 260, 74, 12);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = "bold 26px system-ui";
  ctx.textAlign = "center";
  ctx.fillText("BASE", W / 2, 46);

  // Ворота
  for (const g of S.gates) {
    const isDiv = g.type === "div2";
    ctx.fillStyle = isDiv ? "#e34b4b" : "#4bb5e3";
    ctx.globalAlpha = 0.38;
    drawRounded(g.x - g.w / 2, g.y - g.h / 2, g.w, g.h, 10);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fff";
    ctx.font = "bold 24px system-ui";
    ctx.textAlign = "center";
    const label = g.type === "div2" ? "÷2" : g.type === "x2" ? "×2" : "×3";
    ctx.fillText(label, g.x, g.y + 8);
  }

  // Мобы
  for (const m of S.mobs) {
    ctx.fillStyle = m.team === "blue" ? "#4bb5e3" : "#e34b4b";
    ctx.beginPath();
    ctx.arc(m.x, m.y, 11, 0, Math.PI * 2);
    ctx.fill();
  }

  // Пушка
  ctx.fillStyle = "#9aa0b5";
  drawRounded(S.cannonX - 44, H - 64, 88, 64, 10);
  ctx.fill();
  ctx.fillStyle = "#0e0f14";
  ctx.font = "bold 20px system-ui";
  ctx.textAlign = "center";
  ctx.fillText(String(S.crowd), S.cannonX, H - 26);

  // HP бары
  ctx.fillStyle = "#222";
  ctx.fillRect(20, 88, 220, 14);
  ctx.fillStyle = "#e34b4b";
  ctx.fillRect(20, 88, 220 * Math.max(0, S.baseHP / S.baseMaxHP), 14);

  ctx.fillStyle = "#222";
  ctx.fillRect(W - 240, 88, 220, 14);
  ctx.fillStyle = "#4bb5e3";
  ctx.fillRect(W - 240, 88, 220 * Math.max(0, S.playerHP / 100), 14);

  // HUD
  document.getElementById("hudL").textContent = `Ур. ${S.level} · 🪙 ${S.coins}`;
  document.getElementById("hudR").textContent = `Толпа: ${S.crowd}`;

  // Экран ожидания
  if (S.state === "ready") {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 40px system-ui";
    ctx.fillText("CROWD GATES", W / 2, H / 2 - 50);
    ctx.font = "24px system-ui";
    ctx.fillText("Зажми палец и веди пушкой", W / 2, H / 2 + 10);
    ctx.fillStyle = "#4bb5e3";
    ctx.fillText("Стрельба идёт, пока держишь палец", W / 2, H / 2 + 50);
  }

  // Экран результата и выбор постоянного улучшения.
  if (S.state === "win" || S.state === "lose") {
    ctx.fillStyle = "rgba(3,8,19,0.84)";
    ctx.fillRect(0, 0, W, H);
    const won = S.state === "win";
    ctx.fillStyle = won ? "rgba(15,74,87,0.98)" : "rgba(83,27,48,0.98)";
    drawRounded(38, H/2 - 235, W - 76, 470, 30); ctx.fill();
    ctx.strokeStyle = won ? "rgba(83,232,205,0.7)" : "rgba(255,110,130,0.7)";
    ctx.lineWidth = 2; drawRounded(38, H/2 - 235, W - 76, 470, 30); ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.font = "900 44px system-ui";
    ctx.fillText(won ? "ПОБЕДА!" : "ПОРАЖЕНИЕ", W/2, H/2 - 176);
    ctx.fillStyle = "#a9f5df"; ctx.font = "800 25px system-ui";
    ctx.fillText("+" + S.reward + " МОНЕТ   •   +" + S.ratingGain + " РЕЙТИНГ", W/2, H/2 - 132);
    ctx.fillStyle = "#fff"; ctx.font = "800 23px system-ui";
    ctx.fillText("ВЫБЕРИ УЛУЧШЕНИЕ", W/2, H/2 - 82);
    const cards = [
      ["crowd", "БОЛЬШЕ БОЙЦОВ", "+3 к стартовой толпе", 70, H/2 - 58],
      ["speed", "БЫСТРЕЕ ОГОНЬ", "−8 мс между выстрелами", 370, H/2 - 58],
      ["cannon", "КРЕПЧЕ ПУШКА", "+20 к здоровью", 70, H/2 + 30],
      ["damage", "СИЛЬНЕЕ БОЙЦЫ", "+0.35 к скорости", 370, H/2 + 30]
    ];
    for (const [key, title, desc, x, y] of cards) {
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      drawRounded(x, y, 280, 72, 15); ctx.fill();
      ctx.strokeStyle = "rgba(180,225,255,0.35)";
      drawRounded(x, y, 280, 72, 15); ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.font = "800 17px system-ui";
      ctx.fillText(title, x + 140, y + 27);
      ctx.fillStyle = "#b9d8e9"; ctx.font = "14px system-ui";
      ctx.fillText(desc, x + 140, y + 52);
    }
    ctx.fillStyle = "#d9e8f7"; ctx.font = "18px system-ui";
    ctx.fillText("Коснись карточки для покупки • любое другое место — дальше", W/2, H/2 + 145);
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
  (e) => {
    if (S.state === "win" || S.state === "lose") {
      const x = ((e.clientX - canvas.getBoundingClientRect().left) / canvas.getBoundingClientRect().width) * W;
      const y = ((e.clientY - canvas.getBoundingClientRect().top) / canvas.getBoundingClientRect().height) * H;
      const choices = [
        { key: "crowd", x: 70, y: H/2 - 112 },
        { key: "speed", x: 370, y: H/2 - 112 },
        { key: "cannon", x: 70, y: H/2 - 24 },
        { key: "damage", x: 370, y: H/2 - 24 }
      ];
      const chosen = choices.find(c => x >= c.x && x <= c.x + 280 && y >= c.y && y <= c.y + 72);
      const nextLevel = S.state === "win" ? S.level + 1 : S.level;
      if (chosen) {
        api("/api/upgrade", { choice: chosen.key }).then(r => {
          S.user = r.user; S.coins = r.user.coins;
          reset(nextLevel, S.user.start_count || 15);
        }).catch(err => {
          console.warn("Upgrade:", err);
          reset(nextLevel, S.user?.start_count || 15);
        });
      } else {
        reset(nextLevel, S.user?.start_count || 15);
      }
      if (!chosen) S.state = "ready";
    } else if (S.state === "ready") {
      S.state = "playing";
      S.dragging = true;
    } else if (S.state === "win") {
      reset(S.level + 1, S.user?.start_count || 15);
      S.state = "ready";
    } else if (S.state === "lose") {
      reset(S.level, S.user?.start_count || 15);
      S.state = "ready";
    } else if (S.state === "playing") {
      S.dragging = true;
    }
    canvas.setPointerCapture?.(e.pointerId);
    setCannon(e);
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