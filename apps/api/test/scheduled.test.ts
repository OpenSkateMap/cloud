import { expect, spyOn, test } from "bun:test";
import worker from "../src/index.ts";
import { SCHEDULES } from "../src/schedules.ts";
import { bindings } from "./support.ts";

test("a night the database can't be reached fails each housekeeping job on its own, never the ones after it", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const controller = { cron: SCHEDULES.housekeeping, scheduledTime: Date.now(), noRetry: () => {} };
    await worker.scheduled(controller, bindings() as unknown as Env);
    expect(log.mock.calls.map(([label]) => label)).toEqual(["Housekeeping failed", "Apple account deletions failed", "Curator lapses failed"]);
  } finally {
    log.mockRestore();
  }
});
