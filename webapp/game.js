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
  cannonX: W / 2,
  mobs: [],
  gates: [],
  baseHP: 100,
  baseMaxHP: 100,
  playerHP: 100,
  coins: 0,
  level: 1,
  running: true,
  elapsed: 0,
  lastBlue: 0,
  lastRed: 0,
  blueRate: 90,
  redRate: 700,
  reward: 0,
  user: null,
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

function makeGates(level) {
  const g = [
    { id: 1, y: 950, x: W * 0.30, type: "x2" },
    { id: 2, y: 950, x: W * 0.70, type: "div2" },
    { id: 3, y: 700, x: W * 0.50, type: level >= 3 ? "x3" : "x2" },
  ];
  if (level >= 2) {
    g.push({ id: 4, y: 450, x: W * 0.30, type: "div2" });
    g.push({ id: 5, y: 450, x: W * 0.70, type: "x2" });
  }
  return g;
}

function reset(level) {
  S.level = level;
  S.gates = makeGates(level);
  S.mobs = [];
  S.baseHP = 100 + level * 20;
  S.baseMaxHP = S.baseHP;
  S.playerHP = 100;
  S.running = true;
  S.elapsed = 0;
  S.lastBlue = 0;
  S.lastRed = 0;
  S.blueRate = Math.max(50, 90 - level * 3);
  S.redRate = Math.max(250, 700 - level * 40);
  S.reward = 0;
}

function spawnBlue(x) {
  S.mobs.push({ x, y: H - 80, team: "blue", speed: 5, passed: new Set() });
}

function spawnRed(level) {
  const n = 1 + Math.floor(level / 3);
  for (let i = 0; i < n; i++) {
    S.mobs.push({
      x: 40 + Math.random() * (W - 80),
      y: 60,
      team: "red",
      speed: 2.2 + level * 0.05,
    });
  }
}

function win() {
  if (!S.running) return;
  S.running = false;
  finish(true);
}

function lose() {
  if (!S.running) return;
  S.running = false;
  finish(false);
}

async function finish(winFlag) {
  try {
    const r = await api("/api/run/finish", { win: winFlag, level: S.level });
    S.user = r.user;
    S.coins = r.user.coins;
    S.reward = r.reward;
  } catch (e) {
    console.error(e);
  }
  setTimeout(() => {
    reset(winFlag ? S.level + 1 : S.level);
  }, 1200);
}

function update(dt) {
  if (!S.running) return;
  S.elapsed += dt;

  if (S.elapsed - S.lastBlue > S.blueRate) {
    S.lastBlue = S.elapsed;
    if (S.mobs.length < 500) spawnBlue(S.cannonX);
  }
  if (S.elapsed - S.lastRed > S.redRate) {
    S.lastRed = S.elapsed;
    spawnRed(S.level);
  }

  for (const m of S.mobs) {
    if (m.dead) continue;
    if (m.team === "blue") {
      const prevY = m.y;
      m.y -= m.speed;
      for (const g of S.gates) {
        if (m.passed.has(g.id)) continue;
        if (prevY > g.y && m.y <= g.y && Math.abs(m.x - g.x) <= 90) {
          m.passed.add(g.id);
          if (g.type === "x2") {
            S.mobs.push({ ...m, passed: new Set(m.passed) });
          } else if (g.type === "x3") {
            S.mobs.push({ ...m, passed: new Set(m.passed) });
            S.mobs.push({ ...m, passed: new Set(m.passed) });
          } else if (g.type === "div2") {
            m.dead = true;
          }
        }
      }
      if (m.y < 90) {
        m.dead = true;
        S.baseHP -= 1;
        if (S.baseHP <= 0) return win();
      }
    } else {
      m.y += m.speed;
      if (m.y > H - 60) {
        m.dead = true;
        S.playerHP -= 10;
        if (S.playerHP <= 0) return lose();
      }
    }
  }

  for (let i = 0; i < S.mobs.length; i++) {
    const a = S.mobs[i];
    if (a.dead) continue;
    for (let j = i + 1; j < S.mobs.length; j++) {
      const b = S.mobs[j];
      if (b.dead || a.team === b.team) continue;
      const dx = a.x - b.x, dy = a.y - b.y;
      if (dx * dx + dy * dy < 26 * 26) {
        a.dead = true;
        b.dead = true;
        break;
      }
    }
  }

  S.mobs = S.mobs.filter((m) => !m.dead);
}

function draw() {
  ctx.fillStyle = "#14161e";
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = "#e34b4b";
  ctx.fillRect(W / 2 - 120, 0, 240, 70);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 26px system-ui";
  ctx.textAlign = "center";
  ctx.fillText("BASE", W / 2, 45);

  for (const g of S.gates) {
    ctx.fillStyle = g.type === "div2" ? "#e34b4b" : "#4bb5e3";
    ctx.globalAlpha = 0.35;
    ctx.fillRect(g.x - 90, g.y - 14, 180, 28);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#fff";
    ctx.font = "bold 22px system-ui";
    ctx.textAlign = "center";
    ctx.fillText(g.type === "div2" ? "÷2" : g.type, g.x, g.y + 8);
  }

  for (const m of S.mobs) {
    ctx.fillStyle = m.team === "blue" ? "#4bb5e3" : "#e34b4b";
    ctx.beginPath();
    ctx.arc(m.x, m.y, 11, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = "#9aa0b5";
  ctx.fillRect(S.cannonX - 40, H - 60, 80, 60);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(S.cannonX, H - 60, 12, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#222";
  ctx.fillRect(20, 80, 220, 14);
  ctx.fillStyle = "#e34b4b";
  ctx.fillRect(20, 80, 220 * Math.max(0, S.baseHP / S.baseMaxHP), 14);

  ctx.fillStyle = "#222";
  ctx.fillRect(W - 240, 80, 220, 14);
  ctx.fillStyle = "#4bb5e3";
  ctx.fillRect(W - 240, 80, 220 * Math.max(0, S.playerHP / 100), 14);

  document.getElementById("hudL").textContent = `Ур. ${S.level} · 🪙 ${S.coins}`;
  document.getElementById("hudR").textContent = S.running
    ? ""
    : S.reward
      ? `+${S.reward} 🪙`
      : "Поражение";
}

let lastT = performance.now();
function loop(t) {
  const dt = Math.min(50, t - lastT);
  lastT = t;
  update(dt);
  draw();
  requestAnimationFrame(loop);
}

let dragging = false;

function setCannon(e) {
  const rect = canvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * W;
  S.cannonX = Math.max(60, Math.min(W - 60, x));
}

canvas.addEventListener(
  "pointerdown",
  (e) => {
    dragging = true;
    canvas.setPointerCapture?.(e.pointerId);
    setCannon(e);
    e.preventDefault();
  },
  { passive: false }
);

canvas.addEventListener(
  "pointermove",
  (e) => {
    if (!dragging) return;
    setCannon(e);
    e.preventDefault();
  },
  { passive: false }
);

canvas.addEventListener("pointerup", () => { dragging = false; });
canvas.addEventListener("pointercancel", () => { dragging = false; });

(async () => {
  try {
    const r = await api("/api/auth", {});
    S.user = r.user;
    S.coins = r.user.coins;
    reset(r.user.level);
  } catch (e) {
    console.error(e);
    reset(1);
  }
  requestAnimationFrame(loop);
})();