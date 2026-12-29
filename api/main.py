import os
import logging
import json
import hmac
import hashlib
import asyncio
import time
import uuid
import urllib.parse
import aiosqlite
from fastapi import FastAPI, Header, HTTPException, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from aiogram import Bot, Dispatcher
from aiogram.filters import CommandStart
from aiogram.types import (
    Message,
    Update,
    WebAppInfo,
    InlineKeyboardMarkup,
    InlineKeyboardButton,
)
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode

BOT_TOKEN = os.environ.get("BOT_TOKEN", "")
WEBAPP_URL = (
    os.environ.get("WEBAPP_URL")
    or os.environ.get("RENDER_EXTERNAL_URL")
    or "https://example.com/"
).rstrip("/") + "/"

DB_PATH = os.environ.get("DB_PATH", "game.db")

app = FastAPI()
logger = logging.getLogger("crowd_gates")


@app.middleware("http")
async def prevent_stale_webapp_cache(request: Request, call_next):
    response = await call_next(request)
    if request.url.path in {"/", "/index.html", "/game.js"}:
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

bot = Bot(
    token=BOT_TOKEN,
    default=DefaultBotProperties(parse_mode=ParseMode.HTML),
) if BOT_TOKEN else None
dp = Dispatcher()
WEBHOOK_SECRET = hashlib.sha256(f"crowd-gates:{BOT_TOKEN}".encode()).hexdigest()[:48] if BOT_TOKEN else ""




async def db_init():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""
        CREATE TABLE IF NOT EXISTS users (
            telegram_id INTEGER PRIMARY KEY,
            username TEXT,
            coins INTEGER DEFAULT 0,
            level INTEGER DEFAULT 1,
            power INTEGER DEFAULT 1,
            start_count INTEGER DEFAULT 10
        )
        """)
        await db.execute("""
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            telegram_id INTEGER,
            level INTEGER,
            result TEXT,
            reward INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """)
        await db.execute("""
        CREATE TABLE IF NOT EXISTS run_sessions (
            run_id TEXT PRIMARY KEY,
            telegram_id INTEGER NOT NULL,
            level INTEGER NOT NULL,
            started_at REAL NOT NULL,
            finished_at REAL,
            status TEXT NOT NULL DEFAULT 'active',
            reward INTEGER NOT NULL DEFAULT 0,
            rating_gain INTEGER NOT NULL DEFAULT 0
        )
        """)
        cur = await db.execute("PRAGMA table_info(users)")
        columns = {row[1] for row in await cur.fetchall()}
        for name, definition in [
            ("fire_rate", "INTEGER DEFAULT 1"),
            ("cannon_hp", "INTEGER DEFAULT 1"),
            ("rating", "INTEGER DEFAULT 0"),
            ("damage", "INTEGER DEFAULT 1"),
        ]:
            if name not in columns:
                await db.execute(f"ALTER TABLE users ADD COLUMN {name} {definition}")
        await db.commit()


async def get_user(tg_id: int, username: str | None = None) -> dict:
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM users WHERE telegram_id=?", (tg_id,))
        row = await cur.fetchone()
        if not row:
            await db.execute(
                "INSERT INTO users(telegram_id, username) VALUES(?, ?)",
                (tg_id, username),
            )
            await db.commit()
            cur = await db.execute("SELECT * FROM users WHERE telegram_id=?", (tg_id,))
            row = await cur.fetchone()
        return dict(row)


async def add_coins(tg_id: int, amount: int):
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            "UPDATE users SET coins = coins + ? WHERE telegram_id=?",
            (amount, tg_id),
        )
        await db.commit()


async def add_run(tg_id: int, level: int, result: str, reward: int):
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            "INSERT INTO runs(telegram_id, level, result, reward) VALUES(?, ?, ?, ?)",
            (tg_id, level, result, reward),
        )
        await db.commit()


async def bump_level(tg_id: int):
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            "UPDATE users SET level = level + 1 WHERE telegram_id=?",
            (tg_id,),
        )
        await db.commit()


@dp.message(CommandStart())
async def start(message: Message):
    kb = InlineKeyboardMarkup(
        inline_keyboard=[
            [InlineKeyboardButton(text="🎮 Играть", web_app=WebAppInfo(url=WEBAPP_URL))]
        ]
    )
    await message.answer("Привет! Жми кнопку — и в бой.", reply_markup=kb)


def verify(x_init_data: str = Header(None, alias="X-Init-Data")) -> dict:
    if not x_init_data:
        raise HTTPException(401, "unauthorized")
    parsed = dict(urllib.parse.parse_qsl(x_init_data, keep_blank_values=True))
    received = parsed.pop("hash", None)
    if not received:
        raise HTTPException(401, "no hash")
    dcs = "\n".join(f"{k}={v}" for k, v in sorted(parsed.items()))
    secret = hmac.new(b"WebAppData", BOT_TOKEN.encode(), hashlib.sha256).digest()
    calc = hmac.new(secret, dcs.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc, received):
        raise HTTPException(401, "bad sign")
    try:
        auth_date = int(parsed.get("auth_date", "0"))
    except (TypeError, ValueError):
        raise HTTPException(401, "invalid auth_date")
    now = int(time.time())
    if auth_date <= 0 or auth_date > now + 60 or now - auth_date > 86400:
        raise HTTPException(401, "expired init data")
    try:
        user = json.loads(parsed.get("user", "{}"))
    except json.JSONDecodeError:
        raise HTTPException(401, "invalid user data")
    if "id" not in user:
        raise HTTPException(401, "no user")
    return user


@app.on_event("startup")
async def _startup():
    await db_init()
    if bot:
        # Register one webhook and verify the exact public URL before serving traffic.
        webhook_url = f"{WEBAPP_URL.rstrip('/')}/telegram/webhook"
        await bot.set_webhook(
            url=webhook_url,
            secret_token=WEBHOOK_SECRET,
            allowed_updates=dp.resolve_used_update_types(),
            drop_pending_updates=False,
        )
        info = await bot.get_webhook_info()
        if info.url != webhook_url:
            raise RuntimeError("Telegram webhook URL verification failed")
        logger.info(
            "Telegram webhook ready; pending_updates=%s; last_error=%s",
            info.pending_update_count,
            info.last_error_message,
        )


@app.post("/telegram/webhook")
async def telegram_webhook(request: Request):
    if not bot:
        raise HTTPException(503, "bot is not configured")
    supplied_secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
    if not hmac.compare_digest(supplied_secret, WEBHOOK_SECRET):
        raise HTTPException(403, "invalid webhook secret")
    try:
        payload = await request.json()
        update = Update.model_validate(payload, context={"bot": bot})
    except Exception as exc:
        raise HTTPException(400, "invalid Telegram update") from exc
    logger.info("Telegram update received: update_id=%s", update.update_id)
    try:
        await dp.feed_update(bot, update)
    except Exception:
        logger.exception("Telegram update handler failed")
        raise
    return {"ok": True}


@app.get("/health")
async def health():
    if not bot:
        raise HTTPException(503, "bot is not configured")
    info = await bot.get_webhook_info()
    expected_url = f"{WEBAPP_URL.rstrip('/')}/telegram/webhook"
    webhook_ok = info.url == expected_url
    return {
        "ok": webhook_ok,
        "bot_configured": True,
        "webhook_configured": webhook_ok,
        "pending_updates": info.pending_update_count,
        "last_error_message": info.last_error_message,
    }


@app.on_event("shutdown")
async def _shutdown():
    if bot:
        await bot.session.close()


@app.post("/api/auth")
async def auth(u: dict = Depends(verify)):
    user = await get_user(u["id"], u.get("username"))
    return {"user": user}


@app.get("/api/profile")
async def profile(u: dict = Depends(verify)):
    return await get_user(u["id"], u.get("username"))


@app.post("/api/run/start")
async def run_start(u: dict = Depends(verify)):
    user = await get_user(u["id"])
    run_id = uuid.uuid4().hex
    now = time.time()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            "UPDATE run_sessions SET status='expired' WHERE status='active' AND started_at < ?",
            (now - 4 * 3600,),
        )
        await db.execute(
            "DELETE FROM run_sessions WHERE started_at < ? AND status != 'active'",
            (now - 14 * 86400,),
        )
        await db.execute(
            "INSERT INTO run_sessions(run_id, telegram_id, level, started_at, status) VALUES(?,?,?,?, 'active')",
            (run_id, u["id"], int(user["level"]), now),
        )
        await db.commit()
    return {"run_id": run_id, "level": int(user["level"])}


@app.post("/api/run/finish")
async def run_finish(payload: dict, u: dict = Depends(verify)):
    if type(payload.get("win")) is not bool:
        raise HTTPException(400, "win must be boolean")
    run_id = payload.get("run_id")
    if not isinstance(run_id, str) or not run_id or len(run_id) > 64:
        raise HTTPException(400, "run_id is required")
    try:
        kills = max(0, min(500, int(payload.get("kills", 0))))
    except (TypeError, ValueError):
        raise HTTPException(400, "invalid kills")

    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.execute("BEGIN IMMEDIATE")
        cur = await db.execute(
            "SELECT * FROM run_sessions WHERE run_id=? AND telegram_id=?",
            (run_id, u["id"]),
        )
        session = await cur.fetchone()
        if not session:
            await db.rollback()
            raise HTTPException(404, "run session not found")
        if session["status"] == "finished":
            await db.commit()
            return {
                "reward": int(session["reward"]),
                "rating_gain": int(session["rating_gain"]),
                "user": await get_user(u["id"]),
            }
        if session["status"] != "active":
            await db.rollback()
            raise HTTPException(409, "run session is not active")

        now = time.time()
        duration = now - float(session["started_at"])
        if duration < 1:
            await db.rollback()
            raise HTTPException(400, "run is too short")
        if duration > 4 * 3600:
            await db.rollback()
            raise HTTPException(400, "run session expired")

        level = int(session["level"])
        survived = max(0, min(3600, int(duration)))
        reward = min(200, 5 + level * (12 if payload["win"] else 3) + kills // 3 + survived // 20)
        rating_gain = (
            level * 20 + kills * 3 + survived // 2
            if payload["win"] else kills + survived // 4
        )
        await db.execute(
            "UPDATE run_sessions SET status='finished', finished_at=?, reward=?, rating_gain=? WHERE run_id=? AND status='active'",
            (now, reward, rating_gain, run_id),
        )
        await db.execute(
            "UPDATE users SET coins=coins+?, rating=rating+? WHERE telegram_id=?",
            (reward, rating_gain, u["id"]),
        )
        if payload["win"]:
            await db.execute(
                "UPDATE users SET level=level+1 WHERE telegram_id=?",
                (u["id"],),
            )
        await db.execute(
            "INSERT INTO runs(telegram_id,level,result,reward) VALUES(?,?,?,?)",
            (u["id"], level, "win" if payload["win"] else "lose", reward),
        )
        await db.commit()

    return {
        "reward": reward,
        "rating_gain": rating_gain,
        "user": await get_user(u["id"]),
    }


@app.post("/api/upgrade")
async def upgrade(payload: dict, u: dict = Depends(verify)):
    choices = {
        "crowd": ("start_count", 3, 10, 10),
        "speed": ("fire_rate", 1, 15, 1),
        "cannon": ("cannon_hp", 20, 12, 1),
        "damage": ("damage", 1, 18, 1),
    }
    choice = payload.get("choice")
    if choice not in choices:
        raise HTTPException(400, "unknown upgrade")
    column, increment, base_cost, initial_value = choices[choice]
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT coins, " + column + " FROM users WHERE telegram_id=?", (u["id"],))
        row = await cur.fetchone()
        if not row:
            raise HTTPException(404, "user not found")
        tier = max(1, (int(row[column]) - initial_value) // increment + 1)
        cost = base_cost * tier
        if row["coins"] < cost:
            raise HTTPException(400, "not enough coins")
        await db.execute("UPDATE users SET coins=coins-?, " + column + "=" + column + "+? WHERE telegram_id=?", (cost, increment, u["id"]))
        await db.commit()
    return {"user": await get_user(u["id"]), "cost": cost}

@app.get("/api/leaderboard")
async def leaderboard():
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT telegram_id, username, level, coins, rating "
            "FROM users ORDER BY rating DESC, level DESC LIMIT 20"
        )
        return [dict(r) for r in await cur.fetchall()]


app.mount("/", StaticFiles(directory="webapp", html=True), name="webapp")
