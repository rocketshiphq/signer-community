import { randomUUID } from "node:crypto";
import { type DbExecutor, queryOne } from "../db/connection.ts";
import { getEnv, type EnvSource } from "../utils/env.ts";
import {
  readSignerPortalConfig,
  type SignerPortalConfig,
  signerPortalStaffEmailSchema,
} from "./signer-portal.ts";

export function getConfiguredSignerPortal(
  env: EnvSource = process.env,
): SignerPortalConfig | null {
  const { appUrl, auth } = getEnv(env);
  return auth.betterAuthUrl && auth.betterAuthSecret
    ? readSignerPortalConfig(env, appUrl, auth.betterAuthUrl)
    : null;
}

export async function provisionPortalFolderAccount(
  email: string,
  transaction: DbExecutor,
  portal = getConfiguredSignerPortal(),
): Promise<{ id: string; name: string; email: string } | null> {
  const address = email.trim().toLowerCase();
  if (!portal || !signerPortalStaffEmailSchema.safeParse(address).success) {
    return null;
  }

  return (
    (await queryOne<{ id: string; name: string; email: string }>(
      transaction,
      `INSERT INTO public."user" (id, name, email, signer_portal_pending)
       SELECT $1, $2, $2, true
       WHERE $2 <> $3
         AND NOT EXISTS (SELECT 1 FROM public."user" WHERE lower(email) = $2)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, name, email`,
      [randomUUID(), address, portal.owner],
    )) ??
    (await queryOne<{ id: string; name: string; email: string }>(
      transaction,
      `SELECT id, name, email FROM public."user" member
       WHERE email = $1
         AND (("emailVerified" AND NOT signer_portal_pending)
           OR ($1 <> $2 AND role = 'user'
             AND signer_portal_pending AND NOT "emailVerified"
             AND NOT EXISTS (SELECT 1 FROM public.account WHERE "userId" = member.id)))
       FOR SHARE OF member`,
      [address, portal.owner],
    ))
  );
}
