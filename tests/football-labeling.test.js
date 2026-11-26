// tests/football-labeling.test.js
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { evaluateGoalSequence } from "../services/football-labeling.js";

describe("Football 3-In-A-Row Labeling Tests", () => {
  test("0-0 match: target_no must be 1 (NO streak)", () => {
    const res = evaluateGoalSequence([]);
    assert.equal(res.target_no, 1);
    assert.equal(res.three_in_a_row_occurred, false);
    assert.equal(res.total_goals, 0);
  });

  test("<= 2 goals matches: 1-0, 0-1, 1-1, 2-0, 0-2 are strictly NO (target_no: 1)", () => {
    const scores = [
      [{ team: "home", minute: 15 }], // 1-0
      [{ team: "away", minute: 80 }], // 0-1
      [{ team: "home", minute: 20 }, { team: "away", minute: 65 }], // 1-1
      [{ team: "home", minute: 10 }, { team: "home", minute: 40 }], // 2-0
      [{ team: "away", minute: 30 }, { team: "away", minute: 75 }], // 0-2
    ];

    for (const matchGoals of scores) {
      const res = evaluateGoalSequence(matchGoals);
      assert.equal(res.target_no, 1, `Failed for scoreline of length ${matchGoals.length}`);
      assert.equal(res.three_in_a_row_occurred, false);
    }
  });

  test("Clean 3-0 home sweep: target_no must be 0 (YES streak occurred)", () => {
    const goals = [
      { team: "home", minute: 12 },
      { team: "home", minute: 44 },
      { team: "home", minute: 78 },
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 0);
    assert.equal(res.three_in_a_row_occurred, true);
    assert.equal(res.streak_team, "home");
    assert.equal(res.streak_minute, 78);
    assert.equal(res.max_home_streak, 3);
  });

  test("Clean 0-3 away sweep: target_no must be 0 (YES streak occurred)", () => {
    const goals = [
      { team: "away", minute: 10 },
      { team: "away", minute: 35 },
      { team: "away", minute: 60 },
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 0);
    assert.equal(res.three_in_a_row_occurred, true);
    assert.equal(res.streak_team, "away");
    assert.equal(res.max_away_streak, 3);
  });

  test("3-1 with sequence [H, H, A, H]: opponent interrupted, NO streak (target_no: 1)", () => {
    const goals = [
      { team: "home", minute: 15 },
      { team: "home", minute: 30 },
      { team: "away", minute: 50 }, // Away interruption!
      { team: "home", minute: 80 },
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 1);
    assert.equal(res.three_in_a_row_occurred, false);
    assert.equal(res.max_home_streak, 2);
    assert.equal(res.max_away_streak, 1);
  });

  test("3-1 with sequence [A, H, H, H]: home achieved 3 unanswered, YES streak (target_no: 0)", () => {
    const goals = [
      { team: "away", minute: 10 },
      { team: "home", minute: 25 },
      { team: "home", minute: 55 },
      { team: "home", minute: 70 }, // 3 in a row!
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 0);
    assert.equal(res.three_in_a_row_occurred, true);
    assert.equal(res.streak_team, "home");
    assert.equal(res.streak_minute, 70);
  });

  test("High scoring alternating 4-2 [H, A, H, A, H, H]: NO streak (target_no: 1)", () => {
    const goals = [
      { team: "home", minute: 5 },
      { team: "away", minute: 20 },
      { team: "home", minute: 35 },
      { team: "away", minute: 50 },
      { team: "home", minute: 65 },
      { team: "home", minute: 85 },
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 1);
    assert.equal(res.three_in_a_row_occurred, false);
    assert.equal(res.max_home_streak, 2);
  });

  test("Sorting respects stoppage time (extra_minute) and order_idx", () => {
    // Unsorted input
    const goals = [
      { team: "home", minute: 90, extra_minute: 4, order_idx: 1 },
      { team: "away", minute: 15, extra_minute: 0, order_idx: 0 },
      { team: "home", minute: 90, extra_minute: 2, order_idx: 0 },
      { team: "home", minute: 90, extra_minute: 4, order_idx: 0 },
    ];
    // Sorted: Away 15', Home 90+2', Home 90+4' (idx 0), Home 90+4' (idx 1) -> 3 Home in a row!
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 0);
    assert.equal(res.three_in_a_row_occurred, true);
    assert.equal(res.streak_team, "home");
  });

  test("Own goals assigned to benefiting team", () => {
    const goals = [
      { team: "home", minute: 20 },
      { team: "away", is_own_goal: true, benefiting_team: "home", minute: 40 },
      { team: "home", minute: 60 },
    ];
    const res = evaluateGoalSequence(goals);
    assert.equal(res.target_no, 0);
    assert.equal(res.three_in_a_row_occurred, true);
    assert.equal(res.streak_team, "home");
  });

  test("Disallowed/VAR goals and shootouts are strictly excluded", () => {
    const goals = [
      { team: "home", minute: 10 },
      { team: "home", minute: 25 },
      { team: "home", minute: 40, detail: "Disallowed by VAR" }, // Should be excluded!
      { team: "away", minute: 50 },
      { team: "home", minute: 80 },
    ];
    const res = evaluateGoalSequence(goals);
    // Sequence without VAR goal: Home, Home, Away, Home -> Max streak 2!
    assert.equal(res.target_no, 1);
    assert.equal(res.three_in_a_row_occurred, false);
  });
});
