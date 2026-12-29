import os
import base64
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
from aiogram import F
from aiogram.exceptions import TelegramBadRequest
from aiogram.types import (
    Message,
    CallbackQuery,
    Update,
    WebAppInfo,
    InlineKeyboardMarkup,
    InlineKeyboardButton,
)
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode

from api.rewards import calculate_run_rewards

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

@app.middleware("http")
async def log_run_api_requests(request: Request, call_next):
    if request.url.path not in {"/api/run/start", "/api/run/finish"}:
        return await call_next(request)
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Run API crashed: method=%s path=%s", request.method, request.url.path)
        raise
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    logger.info(
        "Run API request: method=%s path=%s status=%s elapsed_ms=%s",
        request.method, request.url.path, response.status_code, elapsed_ms,
    )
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

def make_run_ticket(telegram_id: int, level: int, started_at: float) -> str:
    """Signed recovery ticket for a run if an ephemeral SQLite instance changes."""
    nonce = uuid.uuid4().hex[:16]
    payload = f"{int(telegram_id)}.{int(level)}.{int(started_at)}.{nonce}".encode()
    encoded = base64.urlsafe_b64encode(payload).decode().rstrip("=")
    key = hashlib.sha256(("crowd-gates-run:" + BOT_TOKEN).encode()).digest()
    signature = hmac.new(key, encoded.encode(), hashlib.sha256).digest()
    sig = base64.urlsafe_b64encode(signature).decode().rstrip("=")
    return encoded + "." + sig


def read_run_ticket(ticket: str, telegram_id: int):
    try:
        encoded, supplied = ticket.split(".", 1)
        key = hashlib.sha256(("crowd-gates-run:" + BOT_TOKEN).encode()).digest()
        expected = base64.urlsafe_b64encode(
            hmac.new(key, encoded.encode(), hashlib.sha256).digest()
        ).decode().rstrip("=")
        if not hmac.compare_digest(expected, supplied):
            return None
        padded = encoded + "=" * (-len(encoded) % 4)
        user_id, level, started_at, nonce = base64.urlsafe_b64decode(padded).decode().split(".")
        if int(user_id) != int(telegram_id) or not nonce:
            return None
        return int(level), float(started_at)
    except (ValueError, TypeError, UnicodeDecodeError):
        return None





async def db_init():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""
        CREATE TABLE IF NOT EXISTS users (
            telegram_id INTEGER PRIMARY KEY,
            username TEXT,
            coins INTEGER DEFAULT 0,
            level INTEGER DEFAULT 1,
            power INTEGER DEFAULT 1,
            start_count INTEGER DEFAULT 10,
            wins INTEGER DEFAULT 0,
            losses INTEGER DEFAULT 0,
            total_runs INTEGER DEFAULT 0,
            total_kills INTEGER DEFAULT 0,
            best_level INTEGER DEFAULT 1,
            current_streak INTEGER DEFAULT 0,
            best_streak INTEGER DEFAULT 0,
            registered_at TEXT DEFAULT CURRENT_TIMESTAMP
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
        cur = await db.execute("PRAGMA table_info(run_sessions)")
        session_columns = {row[1] for row in await cur.fetchall()}
        if "upgrade_choice" not in session_columns:
            await db.execute("ALTER TABLE run_sessions ADD COLUMN upgrade_choice TEXT")
        if "boss_reward_choice" not in session_columns:
            await db.execute("ALTER TABLE run_sessions ADD COLUMN boss_reward_choice TEXT")
        if "coin_reward" not in session_columns:
            await db.execute("ALTER TABLE run_sessions ADD COLUMN coin_reward INTEGER DEFAULT 0")
        cur = await db.execute("PRAGMA table_info(users)")
        columns = {row[1] for row in await cur.fetchall()}
        for name, definition in [
            ("fire_rate", "INTEGER DEFAULT 1"),
            ("cannon_hp", "INTEGER DEFAULT 1"),
            ("rating", "INTEGER DEFAULT 0"),
            ("damage", "INTEGER DEFAULT 1"),
            ("wins", "INTEGER DEFAULT 0"),
            ("losses", "INTEGER DEFAULT 0"),
            ("total_runs", "INTEGER DEFAULT 0"),
            ("total_kills", "INTEGER DEFAULT 0"),
            ("best_level", "INTEGER DEFAULT 1"),
            ("current_streak", "INTEGER DEFAULT 0"),
            ("best_streak", "INTEGER DEFAULT 0"),
            ("bosses_defeated", "INTEGER DEFAULT 0"),
            ("boss_buff_type", "TEXT"),
            ("boss_buff_until_level", "INTEGER DEFAULT 0"),
            ("selected_cannon", "TEXT DEFAULT 'standard'"),
            ("owned_cannons", "TEXT DEFAULT '[\"standard\"]'"),
            ("registered_at", "TEXT"),
        ]:
            if name not in columns:
                await db.execute(f"ALTER TABLE users ADD COLUMN {name} {definition}")
        cur = await db.execute("PRAGMA table_info(runs)")
        run_columns = {row[1] for row in await cur.fetchall()}
        for name, definition in [
            ("kills", "INTEGER DEFAULT 0"),
            ("rating_gain", "INTEGER DEFAULT 0"),
        ]:
            if name not in run_columns:
                await db.execute(f"ALTER TABLE runs ADD COLUMN {name} {definition}")
        await db.execute("""
            UPDATE users SET
                wins=(SELECT COUNT(*) FROM runs WHERE runs.telegram_id=users.telegram_id AND result='win'),
                losses=(SELECT COUNT(*) FROM runs WHERE runs.telegram_id=users.telegram_id AND result='lose'),
                total_runs=(SELECT COUNT(*) FROM runs WHERE runs.telegram_id=users.telegram_id),
                total_kills=(SELECT COALESCE(SUM(kills),0) FROM runs WHERE runs.telegram_id=users.telegram_id),
                best_level=MAX(best_level, COALESCE((SELECT MAX(level) FROM runs WHERE runs.telegram_id=users.telegram_id),1)),
                registered_at=COALESCE(registered_at,CURRENT_TIMESTAMP)
        """)
        await db.commit()


async def get_user(tg_id: int, username: str | None = None) -> dict:
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        # INSERT OR IGNORE makes first-time registration safe under concurrent requests.
        await db.execute(
            "INSERT OR IGNORE INTO users(telegram_id, username) VALUES(?, ?)",
            (tg_id, username),
        )
        if username:
            await db.execute(
                "UPDATE users SET username=? WHERE telegram_id=?",
                (username, tg_id),
            )
        await db.commit()
        cur = await db.execute("SELECT * FROM users WHERE telegram_id=?", (tg_id,))
        row = await cur.fetchone()
        if not row:
            raise RuntimeError("user registration failed")
        return dict(row)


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


def main_menu_keyboard():
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="🎮 Играть", web_app=WebAppInfo(url=WEBAPP_URL))],
        [InlineKeyboardButton(text="👤 Мой профиль", callback_data="profile"),
         InlineKeyboardButton(text="🏆 Общий топ", callback_data="top_all")],
        [InlineKeyboardButton(text="📅 Топ недели", callback_data="top_week"),
         InlineKeyboardButton(text="👥 Игроки", callback_data="players")],
        [InlineKeyboardButton(text="📊 Статистика игры", callback_data="game_stats")],
    ])


@dp.message(CommandStart())
async def start(message: Message):
    await message.answer(
        "⚔️ <b>CROWD GATES</b>\nСобирай отряд, усиливай бойцов и пробивайся к вражеской базе.\n\nВыбери раздел:",
        reply_markup=main_menu_keyboard(),
    )


async def profile_text(tg_id: int) -> str:
    user = await get_user(tg_id)
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT level,result,kills,reward,created_at FROM runs "
            "WHERE telegram_id=? ORDER BY id DESC LIMIT 10", (tg_id,)
        )
        recent = await cur.fetchall()
    name = ("@" + user["username"]) if user.get("username") else "Игрок"
    history = "\n".join(
        f"{'🟢' if r['result']=='win' else '🔴'} Этап {r['level']} · "
        f"{'Победа' if r['result']=='win' else 'Поражение'} · {r['kills']} убийств"
        f"{' · 🏅 Бонус босса +' + str(r['reward']) if r['reward'] else ''}"
        for r in recent
    ) or "Пока нет завершённых боёв."
    return (
        f"👤 <b>{name}</b>\n"
        f"🎯 Текущий этап: <b>{user.get('level',1)}</b>\n"
        f"⭐ Лучший этап: <b>{user.get('best_level',1)}</b>\n"
        f"⚔️ Бои: <b>{user.get('total_runs',0)}</b> · "
        f"Победы: <b>{user.get('wins',0)}</b> · Поражения: <b>{user.get('losses',0)}</b>\n"
        f"💀 Убийства: <b>{user.get('total_kills',0)}</b>\n"
        f"⭐ Рейтинг: <b>{user.get('rating',0)}</b> · Боссов побеждено: <b>{user.get('bosses_defeated',0)}</b>\n"
        f"🪙 Монеты: <b>{user.get('coins',0)}</b> · Пушка: <b>{user.get('selected_cannon','standard')}</b>\n"
        f"🔥 Серия побед: <b>{user.get('current_streak',0)}</b> "
        f"(рекорд {user.get('best_streak',0)})\n"
        f"📅 В игре с: <b>{(user.get('registered_at') or 'неизвестно')[:10]}</b>\n\n"
        f"<b>Последние 10 боёв</b>\n{history}"
    )


async def leaderboard_text(weekly: bool = False) -> str:
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        if weekly:
            cur = await db.execute(
                "SELECT u.username, MAX(r.level) AS score, COUNT(*) AS games "
                "FROM runs r JOIN users u ON u.telegram_id=r.telegram_id "
                "WHERE r.created_at >= datetime('now','-7 days') "
                "GROUP BY r.telegram_id ORDER BY score DESC, games DESC LIMIT 20"
            )
            title = "📅 <b>ТОП НЕДЕЛИ</b>"
        else:
            cur = await db.execute(
                "SELECT username,best_level AS score,total_runs AS games FROM users "
                "ORDER BY best_level DESC,total_runs DESC LIMIT 20"
            )
            title = "🏆 <b>ОБЩИЙ ТОП</b>"
        rows = await cur.fetchall()
    if not rows:
        return title + "\nПока нет результатов. Стань первым!"
    lines = []
    for i, row in enumerate(rows, 1):
        label = ("@" + row["username"]) if row["username"] else "Игрок"
        lines.append(f"{i}. {label} — <b>{row['score'] or 1} этапов</b> · {row['games'] or 0} боёв")
    return title + "\n" + "\n".join(lines)


async def players_text() -> str:
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT username,level,best_level,wins FROM users "
            "WHERE total_runs>0 ORDER BY best_level DESC,level DESC LIMIT 20"
        )
        rows = await cur.fetchall()
    lines = [
        f"{i}. {('@'+r['username']) if r['username'] else 'Игрок'} · "
        f"лучший результат: {r['best_level']} этапов · побед {r['wins']}"
        for i, r in enumerate(rows, 1)
    ]
    return "👥 <b>ИГРОКИ CROWD GATES</b>\n" + ("\n".join(lines) if lines else "Пока игроков нет.")


async def game_stats_text() -> str:
    async with aiosqlite.connect(DB_PATH) as db:
        cur = await db.execute(
            "SELECT COUNT(*), COALESCE(SUM(kills),0), "
            "SUM(CASE WHEN result='win' THEN 1 ELSE 0 END), "
            "SUM(CASE WHEN result='lose' THEN 1 ELSE 0 END) FROM runs"
        )
        games, kills, wins, losses = await cur.fetchone()
        cur = await db.execute("SELECT COUNT(*) FROM users")
        users = (await cur.fetchone())[0]
    return (
        "📊 <b>СТАТИСТИКА CROWD GATES</b>\n"
        f"👥 Игроков: <b>{users}</b>\n"
        f"⚔️ Завершённых боёв: <b>{games or 0}</b>\n"
        f"🟢 Побед: <b>{wins or 0}</b>\n"
        f"🔴 Поражений: <b>{losses or 0}</b>\n"
        f"💀 Убийств: <b>{kills or 0}</b>"
    )


@dp.callback_query(F.data.in_({"profile","top_all","top_week","players","game_stats"}))
async def menu_callback(callback: CallbackQuery):
    try:
        if callback.data == "profile":
            answer = await profile_text(callback.from_user.id)
        elif callback.data == "top_all":
            answer = await leaderboard_text(False)
        elif callback.data == "top_week":
            answer = await leaderboard_text(True)
        elif callback.data == "players":
            answer = await players_text()
        else:
            answer = await game_stats_text()
        try:
            await callback.message.edit_text(answer, reply_markup=main_menu_keyboard())
        except TelegramBadRequest as exc:
            # Telegram returns this when the user taps the currently displayed section again.
            if "message is not modified" not in str(exc).lower():
                raise
    except Exception:
        logger.exception("Bot menu callback failed")
        await callback.message.answer("Не удалось загрузить раздел. Попробуй ещё раз.", reply_markup=main_menu_keyboard())
    await callback.answer()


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
    now = time.time()
    run_id = make_run_ticket(u["id"], int(user["level"]), now)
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
        logger.warning("Run finish rejected: reason=invalid_win")
        raise HTTPException(400, "win must be boolean")
    run_id = payload.get("run_id")
    if not isinstance(run_id, str) or not run_id or len(run_id) > 160:
        logger.warning("Run finish rejected: reason=invalid_run_id")
        raise HTTPException(400, "run_id is required")
    try:
        kills = max(0, min(500, int(payload.get("kills", 0))))
    except (TypeError, ValueError):
        raise HTTPException(400, "invalid kills")

    choices = {"speed": ("fire_rate", 1), "cannon": ("cannon_hp", 20), "damage": ("damage", 1)}
    choice = payload.get("upgrade_choice")
    if choice is not None and (not payload["win"] or choice not in choices):
        raise HTTPException(400, "invalid upgrade choice")
    boss_choices = {"overdrive", "aegis", "heavy"}
    boss_choice = payload.get("boss_reward_choice")
    if boss_choice is not None and (not payload["win"] or payload.get("boss_defeated") is not True or boss_choice not in boss_choices):
        raise HTTPException(400, "invalid boss reward choice")

    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.execute("BEGIN IMMEDIATE")
        cur = await db.execute("SELECT * FROM run_sessions WHERE run_id=? AND telegram_id=?", (run_id, u["id"]))
        session = await cur.fetchone()
        if not session:
            # Render can route requests to instances with different ephemeral SQLite files.
            # Recover only a server-signed ticket issued to this Telegram user.
            recovered = read_run_ticket(run_id, u["id"])
            if not recovered:
                await db.rollback()
                logger.warning("Run finish rejected: reason=session_not_found_or_invalid_ticket")
                raise HTTPException(404, "run session not found; restart the game")
            ticket_level, ticket_started_at = recovered
            now_recovery = time.time()
            if ticket_started_at > now_recovery + 60 or now_recovery - ticket_started_at > 4 * 3600:
                await db.rollback()
                raise HTTPException(409, "run session expired; restart the game")
            await db.execute(
                "INSERT OR IGNORE INTO users(telegram_id, username) VALUES(?, ?)",
                (u["id"], u.get("username")),
            )
            await db.execute(
                "INSERT OR IGNORE INTO run_sessions(run_id,telegram_id,level,started_at,status) "
                "VALUES(?,?,?,?, 'active')",
                (run_id, u["id"], ticket_level, ticket_started_at),
            )
            cur = await db.execute(
                "SELECT * FROM run_sessions WHERE run_id=? AND telegram_id=?",
                (run_id, u["id"]),
            )
            session = await cur.fetchone()
            logger.warning(
                "Run session recovered from signed ticket: level=%s age_seconds=%s",
                ticket_level, int(now_recovery-ticket_started_at),
            )
            if not session:
                await db.rollback()
                raise HTTPException(500, "run session recovery failed")

        # Retries are idempotent: a completed stage can receive one upgrade only.
        if session["status"] == "finished":
            saved_choice = session["upgrade_choice"]
            if choice and saved_choice and saved_choice != choice:
                await db.rollback()
                raise HTTPException(409, "a different upgrade was already applied")
            if choice and not saved_choice:
                column, increment = choices[choice]
                await db.execute(f"UPDATE users SET {column}={column}+? WHERE telegram_id=?", (increment, u["id"]))
                await db.execute("UPDATE run_sessions SET upgrade_choice=? WHERE run_id=?", (choice, run_id))
            await db.commit()
            return {"reward": int(session["reward"]), "rating_gain": int(session["rating_gain"]), "coin_reward": int(session["coin_reward"] or 0), "user": await get_user(u["id"])}
        if session["status"] != "active":
            await db.rollback()
            logger.warning("Run finish rejected: reason=session_not_active run_id=%s status=%s", run_id[:12], session["status"])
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
        boss_defeated = payload.get("boss_defeated") is True
        reward, rating_gain = calculate_run_rewards(
            level=level,
            kills=kills,
            duration_seconds=int(duration),
            won=payload["win"],
            boss_defeated=boss_defeated,
        )
        coin_reward = ((15 + min(20, level // 3) + min(30, kills // 8) + (75 + min(75, level * 2) if boss_defeated else 0))
                       if payload["win"] else min(20, kills // 10))
        await db.execute(
            "UPDATE run_sessions SET status='finished', finished_at=?, reward=?, rating_gain=?, upgrade_choice=?, boss_reward_choice=?, coin_reward=? "
            "WHERE run_id=? AND status='active'",
            (now, reward, rating_gain, choice, boss_choice, coin_reward, run_id),
        )
        await db.execute("UPDATE users SET coins=coins+? WHERE telegram_id=?", (coin_reward, u["id"]))
        if payload["win"]:
            await db.execute(
                "UPDATE users SET level=level+1, wins=wins+1, total_runs=total_runs+1, "
                "total_kills=total_kills+?, rating=rating+?, best_level=MAX(best_level,?), "
                "current_streak=current_streak+1, best_streak=MAX(best_streak,current_streak+1), "
                "bosses_defeated=bosses_defeated+? WHERE telegram_id=?",
                (kills, rating_gain, level, 1 if boss_defeated else 0, u["id"]),
            )
            if choice:
                column, increment = choices[choice]
                await db.execute(f"UPDATE users SET {column}={column}+? WHERE telegram_id=?", (increment, u["id"]))
            if boss_choice:
                await db.execute("UPDATE users SET boss_buff_type=?, boss_buff_until_level=? WHERE telegram_id=?", (boss_choice, level+2, u["id"]))
        else:
            await db.execute(
                "UPDATE users SET level=1, losses=losses+1, total_runs=total_runs+1, "
                "total_kills=total_kills+?, rating=rating+?, best_level=MAX(best_level,?), current_streak=0 "
                "WHERE telegram_id=?",
                (kills, rating_gain, level, u["id"]),
            )
        await db.execute(
            "INSERT INTO runs(telegram_id,level,result,reward,kills,rating_gain) VALUES(?,?,?,?,?,?)",
            (u["id"], level, "win" if payload["win"] else "lose", reward, kills, rating_gain),
        )
        await db.commit()

    logger.info("Run finish saved: run_id=%s win=%s kills=%s reward=%s rating_gain=%s", run_id[:12], payload["win"], kills, reward, rating_gain)
    return {"reward": reward, "rating_gain": rating_gain, "coin_reward": coin_reward, "user": await get_user(u["id"])}


CANNON_CATALOG = {
    "standard": {"name": "Стандартная", "price": 0, "damage": 1.0, "fire_rate": 1.0, "armor": 1.0, "description": "Сбалансированная пушка"},
    "assault": {"name": "Штурмовая", "price": 350, "damage": 1.20, "fire_rate": 1.08, "armor": 1.0, "description": "+20% урона, +8% скорострельности"},
    "rapid": {"name": "Скорострельная", "price": 2200, "damage": 1.0, "fire_rate": 1.28, "armor": 0.95, "description": "+28% скорострельности"},
    "siege": {"name": "Осадная", "price": 8000, "damage": 1.45, "fire_rate": 0.88, "armor": 1.15, "description": "+45% урона, +15% брони"},
    "bastion": {"name": "Бастион", "price": 25000, "damage": 1.15, "fire_rate": 1.0, "armor": 1.55, "description": "+55% брони, +15% урона"},
}


@app.get("/api/shop")
async def shop(u: dict = Depends(verify)):
    user = await get_user(u["id"], u.get("username"))
    owned = json.loads(user.get("owned_cannons") or '["standard"]')
    return {"coins": int(user.get("coins") or 0), "selected": user.get("selected_cannon") or "standard",
            "owned": owned, "cannons": CANNON_CATALOG}


@app.post("/api/shop/select")
async def shop_select(payload: dict, u: dict = Depends(verify)):
    cannon_id = payload.get("cannon_id")
    if cannon_id not in CANNON_CATALOG:
        raise HTTPException(400, "unknown cannon")
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.execute("BEGIN IMMEDIATE")
        cur = await db.execute("SELECT coins,owned_cannons FROM users WHERE telegram_id=?", (u["id"],))
        row = await cur.fetchone()
        if not row:
            await db.rollback()
            raise HTTPException(404, "player not found")
        owned = json.loads(row["owned_cannons"] or '["standard"]')
        item = CANNON_CATALOG[cannon_id]
        if cannon_id not in owned:
            price = int(item["price"])
            if int(row["coins"] or 0) < price:
                await db.rollback()
                raise HTTPException(400, "not enough coins")
            owned.append(cannon_id)
            await db.execute("UPDATE users SET coins=coins-?,owned_cannons=?,selected_cannon=? WHERE telegram_id=?",
                             (price, json.dumps(owned), cannon_id, u["id"]))
        else:
            await db.execute("UPDATE users SET selected_cannon=? WHERE telegram_id=?", (cannon_id, u["id"]))
        await db.commit()
    return {"user": await get_user(u["id"])}


@app.get("/api/leaderboard")
async def leaderboard():
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT username, level, best_level AS score "
            "FROM users ORDER BY best_level DESC, level DESC LIMIT 20"
        )
        return [dict(r) for r in await cur.fetchall()]


app.mount("/", StaticFiles(directory="webapp", html=True), name="webapp")
