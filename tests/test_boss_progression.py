import math
import unittest
from pathlib import Path


class BossProgressionTests(unittest.TestCase):
    def test_projectile_tuning_is_wired_into_the_game(self):
        game = Path("webapp/game.js").read_text()
        self.assertIn("const scaledHp=1050+S.level*14+Math.pow(S.level,1.12)*5;", game)
        self.assertIn("const progression=1+Math.min(.65,(S.level-1)*.006);", game)
        self.assertIn("const damage=Math.min(11,5.2*(unit.damage||1)*progression);", game)
        self.assertIn(".slice(0,14)", game)
        self.assertIn("unit.nextBossShot=S.elapsed+820", game)
        self.assertIn("(shot.x-b.x)**2+(shot.y-b.y)**2<(b.radius+9)**2", game)
        complete = game[game.index("function completeStage("):game.index("function unitRadius(")]
        self.assertIn("finish(win);", complete)

    def test_boss_time_to_defeat_stays_inside_bonus_round_through_level_100(self):
        for level in range(2, 101):
            base_hp = 1050 + level * 14 + math.pow(level, 1.12) * 5
            hp = base_hp * 1.12  # toughest boss: Crusher
            progression = 1 + min(.65, (level - 1) * .006)
            for average_damage in (1, 1.8):
                projectile_damage = min(11, 5.2 * average_damage * progression)
                dps = 14 * projectile_damage / .82
                seconds = hp / dps
                with self.subTest(level=level, average_damage=average_damage):
                    self.assertLess(seconds, 60)
                    self.assertGreater(seconds, 5)


if __name__ == "__main__":
    unittest.main()
