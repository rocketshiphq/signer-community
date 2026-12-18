import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import {
  readSignerPortalConfig,
  verifySignerPortalAssertion,
} from "./signer-portal.ts";

const config = {
  audience: "https://signer.example.com",
  issuer: "https://portal.example.org",
  owner: "sender@staff.example.org",
  secret: "signer-portal-test-secret-for-tests-only",
};
const now = 1_768_123_456_789;
const nowSeconds = Math.floor(now / 1000);
const claims = {
  aud: config.audience,
  email: "sender@staff.example.org",
  exp: nowSeconds + 60,
  iss: config.issuer,
  jti: "4b3baaab0524d3b7ca2c75f565be4744",
  name: "Sample Sender",
};

function assertion(overrides: Record<string, unknown> = {}) {
  const payload = Buffer.from(
    JSON.stringify({ ...claims, ...overrides }),
  ).toString("base64url");
  const signature = createHmac("sha256", config.secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

test("the staff portal sign-in requires explicit matching HTTPS origins and a strong secret", () => {
  const env = {
    SIGNER_STAFF_FRAME_ORIGIN: config.issuer,
    SIGNER_PORTAL_SECRET: config.secret,
    SIGNER_OWNER_EMAIL: config.owner.toUpperCase(),
  };
  assert.deepEqual(
    readSignerPortalConfig(env, config.audience, config.audience),
    config,
  );
  assert.equal(
    readSignerPortalConfig({}, config.audience, config.audience),
    null,
  );
  assert.equal(
    readSignerPortalConfig(env, config.audience, config.issuer),
    null,
  );
  assert.equal(
    readSignerPortalConfig(
      { ...env, SIGNER_PORTAL_SECRET: "short" },
      config.audience,
      config.audience,
    ),
    null,
  );
  assert.equal(
    readSignerPortalConfig(
      {
        ...env,
        SIGNER_STAFF_FRAME_ORIGIN: "http://localhost:8080",
        EMBED_ALLOW_HTTP_ORIGINS: "1",
      },
      config.audience,
      config.audience,
    ),
    null,
  );
});

test("validates the signed assertion, exact origins, six claims, staff email and lifetime", () => {
  const token = assertion();
  assert.deepEqual(
    verifySignerPortalAssertion(token, config.issuer, config, now),
    claims,
  );
  for (const origin of [null, "null", `${config.issuer}/`, config.audience]) {
    assert.equal(verifySignerPortalAssertion(token, origin, config, now), null);
  }
  for (const invalid of [
    { aud: `${config.audience}/` },
    { iss: `${config.issuer}.example.org` },
    { exp: nowSeconds },
    { exp: nowSeconds + 61 },
    { exp: nowSeconds + 1.5 },
    { jti: "short" },
    { email: "sender@staff.example.org.example.org" },
    { email: "sender@example.com" },
    { name: " " },
    { role: "admin" },
  ]) {
    assert.equal(
      verifySignerPortalAssertion(
        assertion(invalid),
        config.issuer,
        config,
        now,
      ),
      null,
    );
  }
  for (const invalid of [
    token + "=",
    token + "\na",
    `X${token}`,
    token.replace(/\..*$/, ".invalid"),
    "a".repeat(2049),
  ]) {
    assert.equal(
      verifySignerPortalAssertion(invalid, config.issuer, config, now),
      null,
    );
  }
});

test("validates signed staff claims independently of the legacy reviewer setting", () => {
  const reviewer = "accounts@staff.example.org";
  const env = {
    SIGNER_STAFF_FRAME_ORIGIN: config.issuer,
    SIGNER_PORTAL_SECRET: config.secret,
    SIGNER_OWNER_EMAIL: config.owner,
  };

  for (const configuredReviewer of [
    undefined,
    "accounts@example.com",
    reviewer,
  ]) {
    const portal = readSignerPortalConfig(
      { ...env, SIGNER_REVIEWER_EMAIL: configuredReviewer?.toUpperCase() },
      config.audience,
      config.audience,
    );
    assert.ok(portal);
    assert.equal(
      portal.reviewer,
      configuredReviewer === reviewer ? reviewer : undefined,
    );
    assert.ok(
      verifySignerPortalAssertion(assertion(), config.issuer, portal, now),
    );
    assert.ok(
      verifySignerPortalAssertion(
        assertion({ email: reviewer.toUpperCase() }),
        config.issuer,
        portal,
        now,
      ),
    );
  }
});
