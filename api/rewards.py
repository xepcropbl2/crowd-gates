"""Deterministic stage and boss reward calculation.

Coins were intentionally retired; boss rewards are now reputation points.
"""
from __future__ import annotations


def calculate_run_rewards(
    level: int,
    kills: int,
    duration_seconds: int,
    won: bool,
    boss_defeated: bool,
) -> tuple[int, int]:
    level = max(1, min(10000, int(level)))
    kills = max(0, min(500, int(kills)))
    survived = max(0, min(3600, int(duration_seconds)))

    if not won:
        return 0, kills + survived // 4

    boss_bonus = min(120, 35 + level * 5) if boss_defeated else 0
    rating_gain = level * 20 + kills * 3 + survived // 2 + boss_bonus
    return boss_bonus, rating_gain
