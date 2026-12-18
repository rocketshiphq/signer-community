import { createHmac, timingSafeEqual } from "node:crypto";

import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Pool } from "pg";
import { z } from "zod";

import { queryOne } from "../db/connection.ts";
import { parseEmbedOrigin } from "../embed-origin.ts";
import { consumeRateLimit } from "../security/rate-limit.ts";
import { getRequestClient } from "../security/request.ts";
import { recordSystemAuditEvent } from "../services/system-audit.ts";
import { getSettings } from "../settings.ts";
import { needsTwoFactorSetup, usesTwoFactor } from "../sign-in-security.ts";
import { readEnv, type EnvSource } from "../utils/env.ts";

export const SIGNER_PORTAL_PATH = "/signer-portal";
const ASSERTION_LIFETIME_SECONDS = 60;
const ASSERTION_MAX_LENGTH = 2048;

export const signerPortalStaffEmailSchema = z
  .email()
  .max(254)
  .regex(/@staff\.example\.org$/i);

const claimsSchema = z.strictObject({
  aud: z.string(),
  email: signerPortalStaffEmailSchema,
  exp: z.number().int(),
  iss: z.string(),
  jti: z.string().regex(/^[a-f0-9]{32,128}$/),
  name: z.string().trim().min(1).max(200),
});

export type SignerPortalConfig = {
  audience: string;
  issuer: string;
  owner: string;
  reviewer?: string;
  secret: string;
};

export function readSignerPortalConfig(
  env: EnvSource,
  appUrl: string | undefined,
  authUrl: string,
): SignerPortalConfig | null {
  const issuer = parseEmbedOrigin(env.SIGNER_STAFF_FRAME_ORIGIN, {});
  const audience = parseEmbedOrigin(appUrl, {});
  const secret = readEnv(env, "SIGNER_PORTAL_SECRET");
  const owner = signerPortalStaffEmailSchema.safeParse(
    readEnv(env, "SIGNER_OWNER_EMAIL")?.toLowerCase(),
  );
  const reviewer = signerPortalStaffEmailSchema.safeParse(
    readEnv(env, "SIGNER_REVIEWER_EMAIL")?.toLowerCase(),
  );

  if (
    !audience ||
    !issuer ||
    issuer === audience ||
    audience !== parseEmbedOrigin(authUrl, {}) ||
    !owner.success ||
    !secret ||
    Buffer.byteLength(secret) < 32
  ) {
    return null;
  }

  return {
    audience,
    issuer,
    owner: owner.data,
    ...(reviewer.success && reviewer.data !== owner.data
      ? { reviewer: reviewer.data }
      : {}),
    secret,
  };
}

export function verifySignerPortalAssertion(
  assertion: string,
  origin: string | null,
  config: SignerPortalConfig,
  now: number,
): z.infer<typeof claimsSchema> | null {
  if (origin !== config.issuer || assertion.length > ASSERTION_MAX_LENGTH) {
    return null;
  }

  const parts = /^([\w-]+)\.([\w-]{43})$/.exec(assertion);
  if (!parts) {
    return null;
  }
  const [, payload, signature] = parts;
  const supplied = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", config.secret).update(payload).digest();
  if (
    supplied.toString("base64url") !== signature ||
    !timingSafeEqual(supplied, expected)
  ) {
    return null;
  }

  const decoded = Buffer.from(payload, "base64url");
  if (decoded.toString("base64url") !== payload) {
    return null;
  }

  try {
    const claims = claimsSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded)),
    );
    const nowSeconds = Math.floor(now / 1000);
    return claims.aud === config.audience &&
      claims.iss === config.issuer &&
      claims.exp > nowSeconds &&
      claims.exp <= nowSeconds + ASSERTION_LIFETIME_SECONDS
      ? claims
      : null;
  } catch {
    return null;
  }
}

function denied() {
  return new APIError("UNAUTHORIZED", {
    message: "Staff portal sign-in was denied.",
  });
}

export function signerPortal(
  config: SignerPortalConfig,
  database: Pool,
  env: EnvSource,
): BetterAuthPlugin {
  return {
    id: "signer-portal",
    endpoints: {
      signerPortal: createAuthEndpoint(
        SIGNER_PORTAL_PATH,
        {
          method: "POST",
          body: z.object({ assertion: z.string().max(ASSERTION_MAX_LENGTH) }),
          metadata: {
            allowedMediaTypes: ["application/x-www-form-urlencoded"],
          },
        },
        async (ctx) => {
          ctx.setHeader("Cache-Control", "no-store");
          const now = Date.now();
          const claims = verifySignerPortalAssertion(
            ctx.body.assertion,
            ctx.headers?.get("origin") ?? null,
            config,
            now,
          );
          if (!claims) {
            throw denied();
          }

          const email = claims.email.toLowerCase();
          const isOwner = email === config.owner;
          const account =
            await ctx.context.internalAdapter.findUserByEmail(email);
          const user = account?.user;
          if (
            !user ||
            (isOwner && !user.emailVerified) ||
            usesTwoFactor(user) ||
            (await needsTwoFactorSetup(await getSettings(env), user, {
              database,
            })) ||
            (await queryOne(
              database,
              "SELECT 1 FROM account_closure_requests WHERE user_id = $1",
              [user.id],
            ))
          ) {
            throw denied();
          }

          if (
            !isOwner &&
            !(await queryOne(
              database,
              `SELECT 1
               FROM public."user" member
               JOIN team_members membership ON membership.user_id = member.id
               JOIN teams ON teams.id = membership.team_id
               WHERE member.id = $1
                 AND (
                   member.role = 'user'
                   OR ($2 AND teams.is_folder AND member.role = 'admin' AND member."emailVerified")
                 )
                 AND member."emailVerified" <> member.signer_portal_pending
                 AND (teams.is_folder OR ($2 AND EXISTS (
                   SELECT 1
                   FROM team_members owner_membership
                   JOIN public."user" owner ON owner.id = owner_membership.user_id
                   WHERE owner_membership.team_id = teams.id
                     AND owner.email = $3 AND owner.role = 'admin' AND owner."emailVerified"
                 )))
               LIMIT 1`,
              [user.id, email === config.reviewer, config.owner],
            ))
          ) {
            throw denied();
          }

          const replay = await consumeRateLimit(
            {
              key: `signer-portal:${claims.jti}`,
              limit: 1,
              now,
              windowMs: 120_000,
            },
            { database },
          );
          if (replay.countedIn !== "database" || !replay.allowed) {
            throw denied();
          }

          if (!user.emailVerified) {
            const activated = await queryOne(
              database,
              `UPDATE public."user" member
               SET "emailVerified" = true, signer_portal_pending = false,
                   name = $3, "updatedAt" = CURRENT_TIMESTAMP
               WHERE member.id = $1 AND member.email = $2 AND member.role = 'user'
                 AND member.signer_portal_pending AND NOT member."emailVerified"
                 AND NOT EXISTS (
                   SELECT 1 FROM public.account WHERE "userId" = member.id
                 )
                 AND EXISTS (
                   SELECT 1 FROM team_members membership
                   JOIN teams ON teams.id = membership.team_id
                   WHERE membership.user_id = member.id AND teams.is_folder
                 )
               RETURNING id`,
              [user.id, email, claims.name],
            );
            if (!activated) {
              throw denied();
            }
          }

          const session = await ctx.context.internalAdapter.createSession(
            user.id,
            true,
          );
          if (!session) {
            throw denied();
          }
          await setSessionCookie(
            ctx,
            {
              session,
              user: user.emailVerified
                ? user
                : { ...user, emailVerified: true, name: claims.name },
            },
            true,
          );
          try {
            await recordSystemAuditEvent(
              {
                actorEmail: user.email,
                actorUserId: user.id,
                event: "sign_in_succeeded",
                metadata: { method: "sso", provider: "staff_portal" },
                targetUserId: user.id,
                ...getRequestClient(ctx.headers, env),
              },
              database,
            );
          } catch (error) {
            console.error(
              "[auth] Could not record a staff portal sign-in:",
              error,
            );
          }
          throw ctx.redirect(isOwner ? "/dashboard" : "/dashboard?view=team");
        },
      ),
    },
  };
}
