import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";

import { replaceDbPoolForTests } from "../db/connection.ts";
import { openTestDatabase } from "../db/test-database.ts";
import { invalidateSettingsCache } from "../settings.ts";
import { addTeamMemberChange } from "../team-changes.ts";
import { listFoldersForUser } from "../teams.ts";
import {
  getConfiguredSignerPortal,
  provisionPortalFolderAccount,
} from "./signer-portal-account.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(
      /^next\/[a-z-]+$/.test(specifier) ? `${specifier}.js` : specifier,
      context,
    );
  },
});

const audience = "https://signer.example.com";
const issuer = "https://portal.example.org";
const portalSecret = "signer-portal-test-secret-for-tests-only";

function sign(email: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      aud: audience,
      email,
      exp: Math.floor(Date.now() / 1000) + 60,
      iss: issuer,
      jti: randomBytes(16).toString("hex"),
      name: "Sample Sender",
    }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", portalSecret).update(payload).digest("base64url")}`;
}

function request(assertion: string, origin = issuer, cookie?: string) {
  return new Request(`${audience}/api/auth/signer-portal`, {
    body: new URLSearchParams({ assertion }),
    headers: {
      ...(cookie ? { cookie } : {}),
      origin,
      "sec-fetch-dest": "iframe",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "cross-site",
    },
    method: "POST",
  });
}

test("the staff portal assertion creates one partitioned Better Auth session for an existing eligible staff account", async (t) => {
  const database = await openTestDatabase();
  const replaced = replaceDbPoolForTests(database);
  invalidateSettingsCache();
  const id = randomUUID();
  const email = `${id}@staff.example.org`;
  t.after(async () => {
    await database.query('DELETE FROM public."user" WHERE id = $1', [id]);
    replaceDbPoolForTests(replaced ?? database);
    invalidateSettingsCache();
    await database.end();
  });
  await database.query(
    'INSERT INTO public."user" (id, name, email, "emailVerified", role) VALUES ($1, $2, $3, false, \'admin\')',
    [id, "Sample Sender", email],
  );
  const { createAppAuth } = await import("./server.ts");
  const env = {
    APP_URL: audience,
    BETTER_AUTH_SECRET: "another-long-random-secret-for-signer-portal-tests",
    BETTER_AUTH_URL: audience,
    PASSWORD_BREACH_CHECK: "off",
    SIGNER_OWNER_EMAIL: email,
    SIGNER_PORTAL_SECRET: portalSecret,
    SIGNER_STAFF_FRAME_ORIGIN: issuer,
  };
  const auth = createAppAuth({ database, env, includeNextCookies: false });
  const reset = await auth.handler(
    new Request(`${audience}/api/auth/request-password-reset`, {
      body: JSON.stringify({ email }),
      headers: { "content-type": "application/json", origin: audience },
      method: "POST",
    }),
  );
  assert.equal(reset.status, 403);
  const verification = await database.query(
    "SELECT 1 FROM public.verification WHERE value = $1",
    [id],
  );
  assert.equal(verification.rowCount, 0);
  assert.equal((await auth.handler(request(sign(email), "null"))).status, 401);
  assert.equal((await auth.handler(request(sign(email)))).status, 401);
  await database.query(
    'UPDATE public."user" SET "emailVerified" = true WHERE id = $1',
    [id],
  );
  const token = sign(email);
  const responses = await Promise.all([
    auth.handler(request(token)),
    auth.handler(request(token)),
  ]);
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [302, 401],
    await Promise.all(
      responses.map((response) => response.clone().text()),
    ).then((bodies) => bodies.join("\n")),
  );
  const success = responses.find((response) => response.status === 302)!;
  assert.equal(success.headers.get("location"), "/dashboard");
  assert.equal(success.headers.get("cache-control"), "no-store");
  const cookies = success.headers.getSetCookie();
  assert.equal(cookies.length, 3);
  for (const cookie of cookies) {
    assert.match(
      cookie,
      /^__Secure-better-auth\.(?:session_token|session_data|dont_remember)=/,
    );
    for (const flag of ["HttpOnly", "Secure", "SameSite=None", "Partitioned"]) {
      assert.ok(cookie.split("; ").includes(flag), `${flag} is present`);
    }
    assert.doesNotMatch(cookie, /; Domain=/i);
  }
  const cookie = cookies.map((entry) => entry.split(";")[0]).join("; ");
  const session = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.equal(session?.user.id, id);
  assert.equal(
    (await auth.handler(request(sign(email), issuer, cookie))).status,
    302,
  );

  await database.query(
    "INSERT INTO public.account_closure_requests (user_id, requested_at, export_expires_at, purge_after_at, updated_at) VALUES ($1, 1, 2, 3, 1)",
    [id],
  );
  assert.equal((await auth.handler(request(sign(email)))).status, 401);
  const disabled = createAppAuth({
    database,
    env: { ...env, SIGNER_PORTAL_SECRET: undefined },
    includeNextCookies: false,
  });
  assert.equal((await disabled.handler(request(sign(email)))).status, 404);
});

test("the staff portal admits folder members and the configured legacy reviewer only", async (t) => {
  const database = await openTestDatabase();
  const replaced = replaceDbPoolForTests(database);
  invalidateSettingsCache();
  const ownerId = randomUUID();
  const reviewerId = randomUUID();
  const teamId = randomUUID();
  const folderId = randomUUID();
  const memberId = randomUUID();
  const owner = `${ownerId}@staff.example.org`;
  const reviewer = `${reviewerId}@staff.example.org`;
  const member = `${memberId}@staff.example.org`;
  t.after(async () => {
    await database.query("DELETE FROM teams WHERE id IN ($1, $2)", [
      teamId,
      folderId,
    ]);
    await database.query('DELETE FROM public."user" WHERE id IN ($1, $2, $3)', [
      ownerId,
      reviewerId,
      memberId,
    ]);
    replaceDbPoolForTests(replaced ?? database);
    invalidateSettingsCache();
    await database.end();
  });

  const { createAppAuth } = await import("./server.ts");
  const auth = createAppAuth({
    database,
    env: {
      APP_URL: audience,
      BETTER_AUTH_SECRET: "another-long-random-secret-for-signer-portal-tests",
      BETTER_AUTH_URL: audience,
      PASSWORD_BREACH_CHECK: "off",
      SIGNER_OWNER_EMAIL: owner,
      SIGNER_PORTAL_SECRET: portalSecret,
      SIGNER_REVIEWER_EMAIL: reviewer,
      SIGNER_STAFF_FRAME_ORIGIN: issuer,
    },
    includeNextCookies: false,
  });
  const signIn = () => auth.handler(request(sign(reviewer.toUpperCase())));
  assert.equal((await signIn()).status, 401);

  await database.query(
    `INSERT INTO public."user" (id, name, email, "emailVerified", role)
     VALUES ($1, 'Owner', $2, true, 'admin'), ($3, 'Reviewer', $4, false, 'user'),
            ($5, 'Folder Member', $6, true, 'user')`,
    [ownerId, owner, reviewerId, reviewer, memberId, member],
  );
  await database.query(
    "INSERT INTO teams (id, name, created_at, updated_at, is_folder) VALUES ($1, $1, 1, 1, false), ($2, $2, 1, 1, true)",
    [teamId, folderId],
  );
  await database.query(
    "INSERT INTO team_members (team_id, user_id, added_at) VALUES ($1, $2, 1), ($1, $3, 1), ($1, $4, 1)",
    [teamId, ownerId, reviewerId, memberId],
  );
  assert.equal((await signIn()).status, 401);
  const signInMember = () => auth.handler(request(sign(member)));
  assert.equal((await signInMember()).status, 401);
  await database.query(
    "INSERT INTO team_members (team_id, user_id, added_at) VALUES ($1, $2, 1)",
    [folderId, memberId],
  );
  assert.equal((await signInMember()).status, 302);
  await database.query(
    `UPDATE public."user" SET role = 'admin' WHERE id = $1`,
    [memberId],
  );
  assert.equal((await signInMember()).status, 401);
  await database.query(
    "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2",
    [folderId, memberId],
  );
  assert.equal((await signInMember()).status, 401);

  await database.query(
    'UPDATE public."user" SET "emailVerified" = true, role = \'admin\' WHERE id = $1',
    [reviewerId],
  );
  assert.equal((await signIn()).status, 401);
  await database.query(
    "INSERT INTO team_members (team_id, user_id, added_at) VALUES ($1, $2, 1)",
    [folderId, reviewerId],
  );
  await database.query(
    `UPDATE public."user" SET "emailVerified" = false WHERE id = $1`,
    [reviewerId],
  );
  assert.equal((await signIn()).status, 401);
  await database.query(
    `UPDATE public."user" SET "emailVerified" = true, "twoFactorEnabled" = true WHERE id = $1`,
    [reviewerId],
  );
  assert.equal((await signIn()).status, 401);
  await database.query(
    `UPDATE public."user" SET "twoFactorEnabled" = false WHERE id = $1`,
    [reviewerId],
  );
  const adminReviewerResponse = await signIn();
  assert.equal(adminReviewerResponse.status, 302);
  assert.equal(
    adminReviewerResponse.headers.get("location"),
    "/dashboard?view=team",
  );
  const adminCookie = adminReviewerResponse.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const adminSession = await auth.api.getSession({
    headers: new Headers({ cookie: adminCookie }),
  });
  assert.equal(adminSession?.user.id, reviewerId);
  const audit = await database.query(
    `SELECT actor_email, metadata FROM system_audit_events
     WHERE actor_user_id = $1 AND event = 'sign_in_succeeded'`,
    [reviewerId],
  );
  assert.deepEqual(audit.rows, [
    {
      actor_email: reviewer,
      metadata: { method: "sso", provider: "staff_portal" },
    },
  ]);
  await database.query(
    "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2",
    [folderId, reviewerId],
  );
  assert.equal((await signIn()).status, 401);
  await database.query(
    "UPDATE public.\"user\" SET role = 'user' WHERE id = $1",
    [reviewerId],
  );

  const response = await signIn();
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/dashboard?view=team");
  const cookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const session = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.equal(session?.user.id, reviewerId);

  await database.query(
    "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2",
    [teamId, reviewerId],
  );
  assert.equal((await signIn()).status, 401);
});

test("a folder admin can grant first portal sign-in and access to their assigned folder", async (t) => {
  const database = await openTestDatabase();
  const replaced = replaceDbPoolForTests(database);
  invalidateSettingsCache();
  const owner = `${randomUUID()}@staff.example.org`;
  const newEmail = `${randomUUID()}@staff.example.org`;
  const unverifiedEmail = `${randomUUID()}@staff.example.org`;
  const unverifiedId = randomUUID();
  const leadId = randomUUID();
  const leadEmail = `${leadId}@staff.example.org`;
  const folderId = randomUUID();
  const otherFolderId = randomUUID();
  t.after(async () => {
    await database.query("DELETE FROM teams WHERE id = ANY($1)", [
      [folderId, otherFolderId],
    ]);
    await database.query('DELETE FROM public."user" WHERE email = ANY($1)', [
      [newEmail, unverifiedEmail, leadEmail],
    ]);
    replaceDbPoolForTests(replaced ?? database);
    invalidateSettingsCache();
    await database.end();
  });

  const env = {
    APP_URL: audience,
    BETTER_AUTH_SECRET: "another-long-random-secret-for-signer-portal-tests",
    BETTER_AUTH_URL: audience,
    PASSWORD_BREACH_CHECK: "off",
    SIGNER_OWNER_EMAIL: owner,
    SIGNER_PORTAL_SECRET: portalSecret,
    SIGNER_STAFF_FRAME_ORIGIN: issuer,
  };
  const originalEnv = Object.entries(env).map(
    ([key]) => [key, process.env[key]] as const,
  );
  t.after(() => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);
  const { createAppAuth } = await import("./server.ts");
  const auth = createAppAuth({ database, env, includeNextCookies: false });
  const signIn = (email: string) => auth.handler(request(sign(email)));
  assert.equal(
    await provisionPortalFolderAccount(
      newEmail,
      database,
      getConfiguredSignerPortal({}),
    ),
    null,
  );
  assert.equal(
    await provisionPortalFolderAccount("external@example.com", database),
    null,
  );
  assert.equal(await provisionPortalFolderAccount(owner, database), null);
  assert.equal((await signIn(newEmail)).status, 401);
  await database.query(
    `INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ($1, $2, $2, true)`,
    [leadId, leadEmail],
  );
  await database.query(
    `INSERT INTO teams (id, name, created_at, updated_at, is_folder)
     VALUES ($1, $1, 1, 1, true), ($2, $2, 1, 1, true)`,
    [folderId, otherFolderId],
  );
  await database.query(
    `INSERT INTO team_members (team_id, user_id, added_at, role) VALUES ($1, $2, 1, 'admin')`,
    [folderId, leadId],
  );
  const result = await addTeamMemberChange(
    { email: leadEmail, userId: leadId },
    folderId,
    async () => ({ email: newEmail.toUpperCase() }),
  );
  assert.equal(result.status, 200);
  const {
    rows: [account],
  } = await database.query<{ id: string }>(
    `SELECT id FROM public."user" WHERE email = $1`,
    [newEmail],
  );
  assert.ok(account);
  const getAccount = async () =>
    (
      await database.query(
        `SELECT "emailVerified", signer_portal_pending, name
         FROM public."user" WHERE id = $1`,
        [account.id],
      )
    ).rows[0];
  assert.deepEqual(await getAccount(), {
    emailVerified: false,
    signer_portal_pending: true,
    name: newEmail,
  });
  await database.query(
    'INSERT INTO public."user" (id, name, email) VALUES ($1, $2, $2)',
    [unverifiedId, unverifiedEmail],
  );
  await database.query(
    "INSERT INTO team_members (team_id, user_id, added_at) VALUES ($1, $2, 1)",
    [folderId, unverifiedId],
  );
  assert.equal((await signIn(unverifiedEmail)).status, 401);
  const passwordSignIn = await auth.handler(
    new Request(`${audience}/api/auth/sign-in/email`, {
      body: JSON.stringify({
        email: newEmail,
        password: "unused-fixture-password",
      }),
      headers: { "content-type": "application/json", origin: audience },
      method: "POST",
    }),
  );
  assert.equal(passwordSignIn.status, 403);
  await database.query(
    `INSERT INTO public.account (id, "accountId", "providerId", "userId", password)
     VALUES ($1, $2, 'credential', $2, 'unused-fixture-password')`,
    [randomUUID(), account.id],
  );
  assert.equal((await signIn(newEmail)).status, 401);
  assert.equal((await getAccount()).emailVerified, false);
  await database.query(`DELETE FROM public.account WHERE "userId" = $1`, [
    account.id,
  ]);
  const response = await signIn(newEmail);
  assert.equal(response.status, 302);
  const cookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const session = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.equal(session?.user.id, account.id);
  assert.deepEqual(
    (await listFoldersForUser(session.user.id, database)).map(({ id }) => id),
    [folderId],
  );
  assert.deepEqual(await getAccount(), {
    emailVerified: true,
    signer_portal_pending: false,
    name: "Sample Sender",
  });
  assert.equal(
    (
      await database.query('SELECT 1 FROM public.account WHERE "userId" = $1', [
        account.id,
      ])
    ).rowCount,
    0,
  );
});
