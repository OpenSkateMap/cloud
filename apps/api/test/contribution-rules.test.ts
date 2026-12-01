import { describe, expect, test } from "bun:test";
import { cappedPerSpot, countedFactEdits, levelFor, paidChecks, pointsFor, streakOf, weekOfDate } from "../src/lib/contribution-rules.ts";

const at = (iso: string) => new Date(iso);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe("points", () => {
  test("each kind of contribution has its weight", () => {
    expect(pointsFor({ newSpots: 1, photos: 0, firstPhotoSpots: 0, videos: 0, factEdits: 0, checks: 0 })).toBe(25);
    expect(pointsFor({ newSpots: 0, photos: 3, firstPhotoSpots: 1, videos: 0, factEdits: 0, checks: 0 })).toBe(25);
    expect(pointsFor({ newSpots: 0, photos: 0, firstPhotoSpots: 0, videos: 2, factEdits: 1, checks: 3 })).toBe(31);
  });

  test("photos and videos count up to a cap per spot", () => {
    const rows = [
      { spotId: "a", count: 2 },
      { spotId: "a", count: 4 },
      { spotId: "b", count: 1 },
    ];
    expect(cappedPerSpot(rows, 3)).toBe(4);
    expect(cappedPerSpot(rows, 2)).toBe(3);
  });

  test("one person's fact edits to a spot within seven days of a counted one count once", () => {
    const edits = [
      { spotId: "a", createdAt: at("2026-11-02T10:00:00Z") },
      { spotId: "a", createdAt: at("2026-11-08T09:59:00Z") },
      { spotId: "b", createdAt: at("2026-11-03T10:00:00Z") },
      { spotId: "a", createdAt: at("2026-11-09T10:00:00Z") },
      { spotId: "a", createdAt: at("2026-11-12T10:00:00Z") },
    ];
    expect(countedFactEdits(edits)).toBe(3);
  });

  test("checks are paid once per spot per UTC week and five a UTC day", () => {
    const monday = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `m${n}`, spotId: `s${n}`, createdAt: at(`2026-11-23T0${n}:00:00Z`) }));
    const sameWeek = { id: "again", spotId: "s1", createdAt: at("2026-11-29T23:59:00Z") };
    const nextWeek = { id: "next", spotId: "s1", createdAt: at("2026-11-30T00:00:00Z") };
    expect([...paidChecks([nextWeek, sameWeek, ...monday])].sort()).toEqual(["m1", "m2", "m3", "m4", "m5", "next"]);
  });

  test("a spot whose check the day's cap left unpaid is paid on another day that week", () => {
    const monday = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `m${n}`, spotId: `s${n}`, createdAt: at(`2026-11-23T0${n}:00:00Z`) }));
    const tuesday = { id: "tue", spotId: "s6", createdAt: at("2026-11-24T10:00:00Z") };
    expect([...paidChecks([...monday, tuesday])].sort()).toEqual(["m1", "m2", "m3", "m4", "m5", "tue"]);
  });
});

describe("levels", () => {
  test("thresholds, then one level every 2,000 with no last level", () => {
    expect(levelFor(0)).toEqual({ level: 1, levelPoints: 0, nextLevelPoints: 50 });
    expect(levelFor(49)).toEqual({ level: 1, levelPoints: 0, nextLevelPoints: 50 });
    expect(levelFor(50)).toEqual({ level: 2, levelPoints: 50, nextLevelPoints: 150 });
    expect(levelFor(5999)).toEqual({ level: 9, levelPoints: 4000, nextLevelPoints: 6000 });
    expect(levelFor(6000)).toEqual({ level: 10, levelPoints: 6000, nextLevelPoints: 8000 });
    expect(levelFor(12_345)).toEqual({ level: 13, levelPoints: 12_000, nextLevelPoints: 14_000 });
  });
});

describe("weekly streak", () => {
  test("nothing yet", () => {
    expect(streakOf([], 100)).toEqual({ streakWeeks: 0, bestStreakWeeks: 0, totalWeeks: 0, thisWeekCounted: false, restWeeks: 0 });
  });

  test("this week still open: the run ends last week, and counting this week adds it", () => {
    expect(streakOf([97, 98, 99], 100)).toMatchObject({ streakWeeks: 3, thisWeekCounted: false });
    expect(streakOf([97, 98, 99, 100], 100)).toMatchObject({ streakWeeks: 4, thisWeekCounted: true, restWeeks: 1 });
  });

  test("a rest week is banked every four weeks in a row, at most two", () => {
    expect(streakOf(range(88, 99), 100)).toMatchObject({ streakWeeks: 12, restWeeks: 2 });
  });

  test("a missed week spends a rest week: the run goes on without counting it", () => {
    expect(streakOf([90, 91, 92, 93, 95, 96, 97, 98, 99], 100)).toEqual({ streakWeeks: 9, bestStreakWeeks: 9, totalWeeks: 9, thisWeekCounted: false, restWeeks: 1 });
    expect(streakOf([94, 95, 96, 97], 99)).toMatchObject({ streakWeeks: 4, restWeeks: 0 });
  });

  test("weeks in a row start over after a covered week", () => {
    expect(streakOf([90, 91, 92, 93, 95, 96, 97], 98)).toMatchObject({ streakWeeks: 7, restWeeks: 0 });
    expect(streakOf([90, 91, 92, 93, 95, 96, 97, 98], 99)).toMatchObject({ streakWeeks: 8, restWeeks: 1 });
  });

  test("two banked rest weeks cover two misses; a third breaks the run, which best and total remember", () => {
    const eight = range(80, 87);
    expect(streakOf([...eight, 90], 91)).toMatchObject({ streakWeeks: 9, restWeeks: 0 });
    expect(streakOf([...eight, 91], 92)).toEqual({ streakWeeks: 1, bestStreakWeeks: 8, totalWeeks: 9, thisWeekCounted: false, restWeeks: 0 });
  });

  test("weeks after this one are ignored", () => {
    expect(streakOf([99, 100, 105], 100)).toMatchObject({ streakWeeks: 2, totalWeeks: 2 });
  });

  test("Mondays a week apart are consecutive week numbers, across a clock change and a year end", () => {
    expect(weekOfDate("2026-03-30") - weekOfDate("2026-03-23")).toBe(1);
    expect(weekOfDate("2027-01-04") - weekOfDate("2026-12-28")).toBe(1);
  });
});
