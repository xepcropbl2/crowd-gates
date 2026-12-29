import math
import unittest
from pathlib import Path


class BossProgressionTests(unittest.TestCase):
    def test_tuning_is_wired_into_the_game(self):
        game = Path("webapp/game.js").read_text()
        self.assertIn("const scaledHp=1600+S.level*40+Math.pow(S.level,1.15)*7;", game)
        self.assertIn("const progressionScale=1+Math.min(1.5,(S.level-1)*.015);", game)
        self.assertIn("const upgradeScale=clamp(1+(averageDamage-1)*.06,1,1.8);", game)
        self.assertIn("const damageScale=clamp(progressionScale*upgradeScale,1,3.2);", game)
        self.assertIn("attackReach=b.type===\"hunter\"?185:150", game)
        self.assertIn("b.recoverUntil=S.elapsed+900", game)
        complete = game[game.index("function completeStage("):game.index("function unitRadius(")]
        self.assertIn("finish(win);", complete)

    def test_boss_time_to_defeat_stays_inside_bonus_round_at_every_level(self):
        for level in range(2, 101):
            base_hp = 1600 + level * 40 + math.pow(level, 1.15) * 7
            hp = base_hp * 1.12  # toughest boss: Crusher
            for attackers in (30, 60, 120):
                base_dps = max(48, min(105, 48 + attackers * .48))
                progression_scale = 1 + min(1.5, (level - 1) * .015)
                for average_damage in (1, 1 + (level - 1) * .25):
                    upgrade_scale = max(1, min(1.8, 1 + (average_damage - 1) * .06))
                    damage_scale = max(1, min(3.2, progression_scale * upgrade_scale))
                    dps = base_dps * damage_scale
                    seconds = hp / dps
                    with self.subTest(level=level, attackers=attackers, average_damage=average_damage):
                        self.assertLess(seconds, 60)
                        self.assertGreater(seconds, 5)


if __name__ == "__main__":
    unittest.main()
