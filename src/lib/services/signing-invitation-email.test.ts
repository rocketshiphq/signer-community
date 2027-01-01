import assert from "node:assert/strict";
import { test } from "node:test";

import { HOSTED_BRANDING } from "../branding.ts";
import { buildSigningInvitationEmail } from "./signing-invitation-email.ts";

process.env.APP_URL ??= "https://sign.example.test";

function invitation(part11: boolean, role: "signer" | "approver" = "signer") {
  return buildSigningInvitationEmail({
    branding: { ...HOSTED_BRANDING, productName: "Designs & Crafts" },
    envelopeTitle: "Batch record",
    part11,
    role,
    senderName: "Ada",
    signerEmail: "pat@example.test",
    signerName: "Pat",
    signingUrl: "https://sign.example.test/sign/token",
  });
}

test("Part 11 invitations explain account verification in text and HTML", () => {
  const message = invitation(true);
  const expected =
    "You will be asked for the email address and password of your own Designs & Crafts account to sign.";
  assert.ok(message.textBody.includes(expected));
  assert.ok(
    message.htmlBody?.includes(`<p>${expected.replace("&", "&amp;")}</p>`),
  );
  assert.doesNotMatch(message.textBody, /do not need/);
  assert.doesNotMatch(message.htmlBody ?? "", /do not need/);
});

test("ordinary signing and approval invitations still require no account", () => {
  for (const role of ["signer", "approver"] as const) {
    const message = invitation(false, role);
    const verb = role === "signer" ? "sign" : "approve";
    assert.ok(
      message.textBody.includes(
        `You do not need a Designs & Crafts account to ${verb}.`,
      ),
    );
    assert.ok(
      message.htmlBody?.includes(
        `<p>You do not need a Designs &amp; Crafts account to ${verb}.</p>`,
      ),
    );
  }
});
