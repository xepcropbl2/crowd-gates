import math
import unittest
from pathlib import Path


class BossProgressionTests(unittest.TestCase):
    def test_tuning_is_wired_into_the_game(self):
        game = Path("webapp/game.js").read_text()
        self.assertIn("const scaledHp=1700+S.level*45+Math.pow(S.level,1.15)*8;", game)
        self.assertIn("const upgradeScale=clamp(1+(averageDamage-1)*.12,1,2.4);", game)
        self.assertIn("attackReach=b.type===\"hunter\"?185:150", game)
        self.assertIn("b.recoverUntil=S.elapsed+900", game)

    def test_boss_time_to_defeat_stays_inside_bonus_round_at_milestones(self):
        for level in (2, 10, 25, 50, 75, 100):
            base_hp = 1700 + level * 45 + math.pow(level, 1.15) * 8
            hp = base_hp * 1.12  # toughest boss: Crusher
            for attackers in (30, 60, 120):
                base_dps = max(48, min(105, 48 + attackers * .48))
                damage_level = 1 + (level - 1) * .25
                upgrade_scale = max(1, min(2.4, 1 + (damage_level - 1) * .12))
                dps = base_dps * upgrade_scale
                seconds = hp / dps
                with self.subTest(level=level, attackers=attackers):
                    self.assertLess(seconds, 60)
                    self.assertGreater(seconds, 5)


if __name__ == "__main__":
    unittest.main()
