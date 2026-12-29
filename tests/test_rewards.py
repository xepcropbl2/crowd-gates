import unittest

from api.rewards import calculate_run_rewards


class RunRewardTests(unittest.TestCase):
    def test_boss_bonus_is_present_at_all_milestones_through_level_100(self):
        for level in (2, 3, 10, 25, 50, 75, 100):
            with self.subTest(level=level):
                reward, rating = calculate_run_rewards(level, 20, 120, True, True)
                self.assertGreater(reward, 0)
                self.assertGreater(rating, reward)

    def test_boss_bonus_scales_and_caps(self):
        self.assertEqual(calculate_run_rewards(2, 0, 0, True, True)[0], 45)
        self.assertEqual(calculate_run_rewards(100, 0, 0, True, True)[0], 120)
        self.assertEqual(calculate_run_rewards(1000, 0, 0, True, True)[0], 120)

    def test_regular_win_has_no_boss_bonus_but_keeps_rating(self):
        reward, rating = calculate_run_rewards(10, 12, 90, True, False)
        self.assertEqual(reward, 0)
        self.assertEqual(rating, 200 + 36 + 45)

    def test_loss_never_grants_boss_reward(self):
        reward, rating = calculate_run_rewards(10, 30, 100, False, True)
        self.assertEqual(reward, 0)
        self.assertEqual(rating, 30 + 25)

    def test_inputs_are_bounded(self):
        reward, rating = calculate_run_rewards(100, 9999, 999999, True, True)
        self.assertEqual(reward, 120)
        self.assertEqual(rating, 2000 + 1500 + 1800 + 120)


if __name__ == "__main__":
    unittest.main()
