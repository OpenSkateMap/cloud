import { describe, expect, test } from "bun:test";
import { cappedPerSpot, countedFactEdits, levelFor, paidChecks, pointsFor, streakOf, weekOfDate, weekStart } from "../src/lib/contribution-rules.ts";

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
    expect(streakOf([], 100)).toMatchObject({ streakWeeks: 0, bestStreakWeeks: 0, totalWeeks: 0, thisWeekCounted: false, restWeeks: 0 });
  });

  test("this week still open: the run ends last week, and counting this week adds it", () => {
    expect(streakOf([97, 98, 99], 100)).toMatchObject({ streakWeeks: 3, thisWeekCounted: false });
    expect(streakOf([97, 98, 99, 100], 100)).toMatchObject({ streakWeeks: 4, thisWeekCounted: true, restWeeks: 1 });
  });

  test("a rest week is banked every four weeks in a row, at most two", () => {
    expect(streakOf(range(88, 99), 100)).toMatchObject({ streakWeeks: 12, restWeeks: 2 });
  });

  test("a missed week spends a rest week: the run goes on without counting it", () => {
    expect(streakOf([90, 91, 92, 93, 95, 96, 97, 98, 99], 100)).toMatchObject({ streakWeeks: 9, bestStreakWeeks: 9, totalWeeks: 9, thisWeekCounted: false, restWeeks: 1 });
    expect(streakOf([94, 95, 96, 97], 99)).toMatchObject({ streakWeeks: 4, restWeeks: 0 });
  });

  test("weeks in a row start over after a covered week", () => {
    expect(streakOf([90, 91, 92, 93, 95, 96, 97], 98)).toMatchObject({ streakWeeks: 7, restWeeks: 0 });
    expect(streakOf([90, 91, 92, 93, 95, 96, 97, 98], 99)).toMatchObject({ streakWeeks: 8, restWeeks: 1 });
  });

  test("two banked rest weeks cover two misses; a third breaks the run, which best and total remember", () => {
    const eight = range(80, 87);
    expect(streakOf([...eight, 90], 91)).toMatchObject({ streakWeeks: 9, restWeeks: 0 });
    expect(streakOf([...eight, 91], 92)).toMatchObject({ streakWeeks: 1, bestStreakWeeks: 8, totalWeeks: 9, thisWeekCounted: false, restWeeks: 0 });
  });

  test("weeks after this one are ignored", () => {
    expect(streakOf([99, 100, 105], 100)).toMatchObject({ streakWeeks: 2, totalWeeks: 2 });
  });

  const states = (counted: number[], thisWeek: number) => streakOf(counted, thisWeek).weeks.map((week) => week.state).join(" ");

  test("the last eight weeks, oldest first, each starting on its Monday", () => {
    const thisWeek = weekOfDate("2026-11-30");
    const { weeks } = streakOf([thisWeek - 1], thisWeek);
    expect(weeks.map((week) => week.start)).toEqual(["2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(weeks.at(-1)?.state).toBe("open");
    expect(streakOf([thisWeek], thisWeek).weeks.at(-1)?.state).toBe("counted");
    expect(weekStart(weekOfDate("2027-01-04"))).toBe("2027-01-04");
  });

  test("week states: nothing yet, and a missed week before any rest is banked", () => {
    expect(states([], 100)).toBe("missed missed missed missed missed missed missed open");
    expect(states([95, 97, 98], 100)).toBe("missed missed counted missed counted counted missed open");
    expect(streakOf([95, 97, 98], 100)).toMatchObject({ streakWeeks: 0, restWeeks: 0 });
  });

  test("week states: a banked rest week spent on a miss keeps the run", () => {
    expect(states([92, 93, 94, 95, 97, 98], 99)).toBe("counted counted counted counted rest counted counted open");
    expect(streakOf([92, 93, 94, 95, 97, 98], 99)).toMatchObject({ streakWeeks: 6, restWeeks: 0 });
  });

  test("week states: the bank holds two at most, so a third miss in a row breaks the run", () => {
    const twelve = range(80, 91);
    expect(streakOf(twelve, 92)).toMatchObject({ restWeeks: 2 });
    expect(states(twelve, 95)).toBe("counted counted counted counted rest rest missed open");
    expect(streakOf(twelve, 95)).toMatchObject({ streakWeeks: 0, restWeeks: 0, bestStreakWeeks: 12 });
    expect(states([...twelve, 94], 95)).toBe("counted counted counted counted rest rest counted open");
    expect(streakOf([...twelve, 94], 95)).toMatchObject({ streakWeeks: 13 });
  });

  test("the states agree with the run: counted weeks back from the last missed one are the streak", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    for (let trial = 0; trial < 500; trial += 1) {
      const thisWeek = 100;
      const counted = range(85, 100).filter(() => random() < 0.6);
      const { weeks, streakWeeks, thisWeekCounted } = streakOf(counted, thisWeek);
      const lastMissed = weeks.findLastIndex((week) => week.state === "missed");
      const run = weeks.slice(lastMissed + 1).filter((week) => week.state === "counted").length;
      if (lastMissed >= 0) expect(run).toBe(streakWeeks);
      else expect(run).toBeLessThanOrEqual(streakWeeks);
      expect(weeks.at(-1)?.state).toBe(thisWeekCounted ? "counted" : "open");
      expect(weeks.filter((week) => week.state === "counted").length).toBe(counted.filter((week) => week > thisWeek - 8).length);
    }
  });

  test("Mondays a week apart are consecutive week numbers, across a clock change and a year end", () => {
    expect(weekOfDate("2026-03-30") - weekOfDate("2026-03-23")).toBe(1);
    expect(weekOfDate("2027-01-04") - weekOfDate("2026-12-28")).toBe(1);
  });
});
