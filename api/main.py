import os
import json
import hmac
import hashlib
import asyncio
import urllib.parse
import aiosqlite
from fastapi import FastAPI, Header, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from aiogram import Bot, Dispatcher
from aiogram.filters import CommandStart
from aiogram.types import (
    Message,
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

DB_PATH = "game.db"

app = FastAPI()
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
    user = json.loads(parsed.get("user", "{}"))
    if "id" not in user:
        raise HTTPException(401, "no user")
    return user


@app.on_event("startup")
async def _startup():
    await db_init()
    if bot:
        asyncio.create_task(dp.start_polling(bot))


@app.post("/api/auth")
async def auth(u: dict = Depends(verify)):
    user = await get_user(u["id"], u.get("username"))
    return {"user": user}


@app.get("/api/profile")
async def profile(u: dict = Depends(verify)):
    return await get_user(u["id"], u.get("username"))


@app.post("/api/run/finish")
async def run_finish(payload: dict, u: dict = Depends(verify)):
    win = payload.get("win") is True
    level = int(payload.get("level", 1))
    reward = 0
    if win:
        reward = min(200, 10 * level)
        await add_coins(u["id"], reward)
        await bump_level(u["id"])
    await add_run(u["id"], level, "win" if win else "lose", reward)
    user = await get_user(u["id"])
    return {"reward": reward, "user": user}


@app.get("/api/leaderboard")
async def leaderboard():
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT telegram_id, username, level, coins "
            "FROM users ORDER BY level DESC, coins DESC LIMIT 20"
        )
        return [dict(r) for r in await cur.fetchall()]


app.mount("/", StaticFiles(directory="webapp", html=True), name="webapp")
