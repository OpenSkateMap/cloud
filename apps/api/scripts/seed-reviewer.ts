import { openDatabase, schema } from "@openskatemap/db";
import { eq } from "drizzle-orm";
import { parseReviewerSettings } from "../src/lib/auth-settings.ts";
import { saveCollection } from "../src/services/collections.ts";
import { saveSubmission } from "../src/services/submissions.ts";

// The app-directory reviewer: a test account (stored, never reviewed, announced or public) with two private spots in a
// private collection, so every MCP tool has something to show. Safe to rerun. Needs DATABASE_URL and REVIEWER_EMAIL.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL");
const email = process.env.REVIEWER_EMAIL?.trim().toLowerCase();
if (!email || !parseReviewerSettings({ REVIEWER_EMAIL: email, REVIEWER_PASSWORD: "x".repeat(24) })) throw new Error("Set REVIEWER_EMAIL");

const USER_ID = "directory-reviewer";
const COLLECTION_ID = "0193e000-0000-7000-8000-00000000a001";
const SPOTS = [
  {
    id: "0193e000-0000-7000-8000-00000000a101",
    title: "Sample Ledges",
    spotKind: "plaza",
    latitude: 41.3829,
    longitude: 2.1671,
    obstacles: ["ledges", "manual pad"],
    description: "A sample spot for app directory review. Only this account sees it.",
  },
  {
    id: "0193e000-0000-7000-8000-00000000a102",
    title: "Sample Stairs",
    spotKind: "street",
    latitude: 51.5071,
    longitude: -0.1165,
    obstacles: ["stairs", "rail"],
    description: "A sample spot for app directory review. Only this account sees it.",
  },
] as const;

const database = await openDatabase(databaseUrl);
try {
  const { db } = database;
  const [holder] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
  // Never turn someone's real account into a test account.
  if (holder && holder.id !== USER_ID) throw new Error("Another account already uses REVIEWER_EMAIL; choose an unused address");

  const now = new Date();
  await db
    .insert(schema.user)
    .values({ id: USER_ID, name: "App Reviewer", email, emailVerified: true, role: "user", createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: schema.user.id, set: { email, role: "user", updatedAt: now } });
  await db.insert(schema.testAccount).values({ userId: USER_ID }).onConflictDoNothing();

  const collection = await saveCollection(db, USER_ID, COLLECTION_ID, { name: "Review samples", description: "Private spots for app directory review", visibility: "private" });
  if (collection.isErr()) throw new Error(`The collection wasn't saved: ${collection.error.message}`);
  for (const { id, ...spot } of SPOTS) {
    const saved = await saveSubmission(db, USER_ID, id, { kind: "new_spot", ...spot, obstacles: [...spot.obstacles], condition: "skateable", note: "", collectionId: COLLECTION_ID, photos: [] });
    if (saved.isErr()) throw new Error(`${spot.title} wasn't saved: ${saved.error.message}`);
  }
  console.log(`Reviewer account ${USER_ID} is a test account with ${SPOTS.length} private spots in "Review samples".`);
} finally {
  await database.close();
}
