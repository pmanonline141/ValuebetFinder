import test from "node:test";
import assert from "node:assert/strict";
import { buildApiSportsEvents, scoreExcludingShootout, labelFromFinalScore, fetchUpcomingFixtures } from "../services/football-data-api.js";

const goal = (teamId, elapsed, extra = null, detail = "Normal Goal", comments = null) => ({
  type: "Goal", detail, comments, team: { id: teamId }, time: { elapsed, extra },
});
const fx = (home, away, events) => ({
  teams: { home: { id: 1 }, away: { id: 2 } }, goals: { home, away }, events,
});

test("goal order is rebuilt and matches the final score", () => {
  const r = buildApiSportsEvents(fx(3, 1, [goal(1, 10), goal(1, 20), goal(2, 30), goal(1, 80)]));
  assert.equal(r.matched, true);
  assert.equal(r.events.map((e) => e.side).join(""), "HHAH");
});

test("stoppage time sorts after the base minute and before the next half", () => {
  const r = buildApiSportsEvents(fx(2, 1, [goal(1, 46), goal(2, 45, 2), goal(1, 90, 3)]));
  assert.equal(r.events.map((e) => e.side).join(""), "AHH");
});

test("own goal is credited to the benefiting side (score check picks the right convention)", () => {
  // Home player scores an own goal: away team benefits. Final 0-1.
  const r = buildApiSportsEvents(fx(0, 1, [goal(1, 33, null, "Own Goal")]));
  assert.equal(r.matched, true);
  assert.equal(r.events[0].side, "A");
  // Other convention (event listed under the beneficiary): same result.
  const r2 = buildApiSportsEvents(fx(0, 1, [goal(2, 33, null, "Own Goal")]));
  assert.equal(r2.matched, true);
  assert.equal(r2.events[0].side, "A");
});

test("events that do not add up to the final score are rejected, not trusted", () => {
  const r = buildApiSportsEvents(fx(3, 0, [goal(1, 10), goal(1, 20)]));
  assert.equal(r.matched, false);
  assert.deepEqual(r.events, []);
});

test("penalty-shootout goals and missed penalties are excluded", () => {
  const evs = [
    goal(1, 20), goal(2, 70),
    goal(1, 120, null, "Penalty", "Penalty Shootout"),
    { type: "Goal", detail: "Missed Penalty", team: { id: 2 }, time: { elapsed: 55, extra: null } },
  ];
  const r = buildApiSportsEvents(fx(1, 1, evs));
  assert.equal(r.matched, true);
  assert.equal(r.events.length, 2);
});

test("0-0 with no events is a valid, matched result", () => {
  const r = buildApiSportsEvents(fx(0, 0, []));
  assert.equal(r.matched, true);
  assert.deepEqual(r.events, []);
});

test("shootout score is excluded from football-data.org scores", () => {
  const s = scoreExcludingShootout({
    duration: "PENALTY_SHOOTOUT",
    fullTime: { home: 5, away: 4 },
    regularTime: { home: 1, away: 1 },
    extraTime: { home: 0, away: 0 },
    penalties: { home: 4, away: 3 },
  });
  assert.deepEqual(s, { home: 1, away: 1 });
  assert.deepEqual(scoreExcludingShootout({ duration: "REGULAR", fullTime: { home: 2, away: 0 } }), { home: 2, away: 0 });
});

test("final-score labelling: exact rules", () => {
  for (const [h, a] of [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1], [2, 2], [1, 2]]) assert.equal(labelFromFinalScore(h, a), "NO", `${h}-${a}`);
  for (const [h, a] of [[3, 0], [0, 4], [5, 1], [1, 5], [7, 2]]) assert.equal(labelFromFinalScore(h, a), "YES", `${h}-${a}`);
  for (const [h, a] of [[3, 1], [4, 1], [3, 2], [4, 2], [6, 2], [1, 3]]) assert.equal(labelFromFinalScore(h, a), null, `${h}-${a}`);
  assert.equal(labelFromFinalScore(null, 1), null);
});

test("labelling agrees with brute force over every goal order, up to 7-7", () => {
  const hasRun3 = (seq) => /HHH|AAA/.test(seq);
  const arrangements = (h, a) => {
    const out = [];
    const go = (hh, aa, s) => {
      if (hh === 0 && aa === 0) return out.push(s);
      if (hh > 0) go(hh - 1, aa, s + "H");
      if (aa > 0) go(hh, aa - 1, s + "A");
    };
    go(h, a, "");
    return out;
  };
  for (let h = 0; h <= 7; h++) for (let a = 0; a <= 7; a++) {
    const flags = arrangements(h, a).map(hasRun3);
    const expected = flags.every((x) => !x) ? "NO" : flags.every((x) => x) ? "YES" : null;
    assert.equal(labelFromFinalScore(h, a), expected, `${h}-${a}`);
  }
});

test("leagues with unsupported or missing codes are skipped without any request", async () => {
  const leagues = [
    { enabled: true, name: "Fake AFCON", code: "AFCON" },
    { enabled: true, name: "No code at all" },
    { enabled: false, name: "Disabled", code: "PL" },
  ];
  const out = await fetchUpcomingFixtures(leagues, 24); // would throw on a missing API key if it tried to fetch
  assert.deepEqual(out, []);
});