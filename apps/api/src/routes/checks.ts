import { z } from "@hono/zod-openapi";
import { success } from "../lib/envelope.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { respondError } from "../lib/respond.ts";
import { answers, authedRoute, jsonBody } from "../lib/routes.ts";
import { IdSchema, SpotCheckDraftSchema, SpotCheckSchema } from "../lib/spot-schemas.ts";
import { limitWrites } from "../middleware/rate-limit.ts";
import { notifyAfter, reviewQueueNotice } from "../services/notifications.ts";
import { approvedByAdmin } from "../services/review.ts";
import { saveSpotCheck } from "../services/spot-checks.ts";

const saveSpotCheckRoute = authedRoute(
  {
    method: "post",
    path: "/v1/spots/{spotId}/checks",
    operationId: "saveSpotCheck",
    tags: ["contribute"],
    summary: "Answer “Still skateable?” or “I was here” at a spot",
    description:
      "One check per rider, spot and UTC day: sending again that day replaces it, so a retry changes nothing. skateable and visited confirm the spot at once (`lastCheckedAt` on its details) and never change it. knobbed and gone never change the spot either: the first such report while none is waiting becomes a suggested edit of its condition (knobbed, or demolished for gone), yours, reviewed like any edit; an admin's applies at once, as their edits do. Published public spots only; otherwise 404.",
    request: { params: z.object({ spotId: IdSchema }), body: jsonBody(SpotCheckDraftSchema) },
    responses: answers(SpotCheckSchema, "SaveSpotCheckResponse", "The day's check as stored"),
  },
  limitWrites("contributions"),
);

export const checks = createRouter().openapi(saveSpotCheckRoute, async (c) => {
  const saved = await saveSpotCheck(c.var.database.db, c.var.user.id, c.req.valid("param").spotId, c.req.valid("json"));
  if (saved.isErr()) return respondError(c, saved.error);
  const { check, edit } = saved.value;
  if (!edit) return c.json(success(check), 200);
  const sent = (await approvedByAdmin(c.var.database.db, c.var.user, edit)) ?? edit;
  await notifyAfter(c, (db) => reviewQueueNotice(db, sent, c.var.user.id));
  return c.json(success({ ...check, editStatus: sent.status }), 200);
});
