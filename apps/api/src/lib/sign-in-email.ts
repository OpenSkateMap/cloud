import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { AppEnv } from "../env.ts";
import { spendBudget } from "../middleware/rate-limit.ts";
import { CODE_LIFETIME_MINUTES, type CodePurpose, issueCode } from "../services/email-codes.ts";
import { parseAuthSettings } from "./auth-settings.ts";
import type { AppError } from "./errors.ts";
import { logFailure } from "./log.ts";
import { respondError } from "./respond.ts";
import { err, ok, type Result } from "./result.ts";

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254))
  .openapi({ description: "Compared trimmed and lowercased", example: "rider@example.com" });

export const EmailCodeRequestSchema = z.object({ email: EmailSchema }).openapi("EmailCodeRequest");

export const EmailSignInSchema = z
  .object({ email: EmailSchema, code: z.string().regex(/^\d{6}$/).openapi({ description: "The 6 digits from the email" }) })
  .openapi("EmailCodeSignInRequest");

const SENDER = { email: "signin@openskatemap.app", name: "OpenSkateMap" };

interface CodeMailEnv {
  readonly EMAIL?: Pick<SendEmail, "send">;
  readonly SIGN_IN_CODE_DELIVERY?: string;
}

export async function sendSignInCode(env: CodeMailEnv, to: string, code: string): Promise<Result<void, "unavailable">> {
  if (env.SIGN_IN_CODE_DELIVERY === "log") {
    console.log("Sign-in code (local delivery)", { code });
    return ok(undefined);
  }
  if (!env.EMAIL) {
    console.error("The EMAIL binding is missing");
    return err("unavailable");
  }
  const line = `Your OpenSkateMap code is ${code}. It expires in ${CODE_LIFETIME_MINUTES} minutes.`;
  try {
    await env.EMAIL.send({
      from: SENDER,
      to,
      subject: `${code} is your OpenSkateMap code`,
      text: `${line}\n\nIf you didn't ask for it, ignore this email.\n`,
      html: `<p style="font-family:-apple-system,system-ui,sans-serif;font-size:16px">Your OpenSkateMap code is <strong style="font-size:22px;letter-spacing:2px">${code}</strong>. It expires in ${CODE_LIFETIME_MINUTES} minutes.</p><p style="font-family:-apple-system,system-ui,sans-serif;font-size:13px;color:#666">If you didn't ask for it, ignore this email.</p>`,
    });
    return ok(undefined);
  } catch (error) {
    logFailure("Sending a sign-in code failed", error);
    return err("unavailable");
  }
}

/** Mails a fresh code to `email`, the same whether or not anyone uses the address. */
export async function mailFreshCode(c: Context<AppEnv>, purpose: CodePurpose, email: string): Promise<Result<void, AppError>> {
  const spent = await spendBudget(c, "OUTREACH_LIMITER", `email-code:${email}`, "Too many codes for this address");
  if (spent) return err(spent);
  const settings = parseAuthSettings(c.env);
  if (!settings) {
    console.error("Auth settings are missing or invalid");
    return err({ code: "internal_error", message: "Something went wrong on our side" });
  }
  const issued = await issueCode(c.var.database.db, settings.secret, purpose, email);
  if (issued.isErr()) {
    return err({ code: "rate_limited", message: "A code is on its way; wait before asking again", details: { retry_after_seconds: issued.error.retryAfterSeconds } });
  }
  const sent = await sendSignInCode(c.env, email, issued.value);
  return sent.isErr() ? err({ code: "unavailable", message: "We couldn't send the code right now" }) : ok(undefined);
}

/** Answers 204 once the code is on its way. */
export async function mailCode(c: Context<AppEnv>, purpose: CodePurpose, email: string) {
  const mailed = await mailFreshCode(c, purpose, email);
  return mailed.isErr() ? respondError(c, mailed.error) : c.body(null, 204);
}
