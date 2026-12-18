import { randomUUID } from "node:crypto";

import { type Browser, expect, type Page, test } from "@playwright/test";

import { e2eSetupToken } from "../playwright.config";
import { E2E_PASSWORD, signInAsAdministrator } from "./support/admin-session";
import { extractLink, waitForEmail } from "./support/outbox";

type FoldersAnswer = {
  manageAll: boolean;
  teams: Array<{
    id: string;
    members: Array<{ email: string; id: string; role: string }>;
  }>;
};

/** Signs up, confirms the address and signs in, from an address of its own. */
async function signUp(browser: Browser, name: string, ipAddress: string) {
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": ipAddress },
  });
  const page = await context.newPage();
  const email = `${name.toLowerCase().replace(/\W+/g, "-")}-${randomUUID().slice(0, 8)}@example.com`;

  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(
    page.getByText("Check your email to verify your sender account."),
  ).toBeVisible();

  const verification = await waitForEmail({
    template: "email_verification",
    to: email,
  });

  await page.goto(extractLink(verification.text, "/api/auth/verify-email"));
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  return { context, email, page };
}

function memberIdOf(answer: FoldersAnswer, folderId: string, email: string) {
  return answer.teams
    .find((folder) => folder.id === folderId)
    ?.members.find((member) => member.email === email)?.id;
}

async function statusOf(
  page: Page,
  method: "delete" | "get" | "patch" | "post" | "put",
  path: string,
  data?: unknown,
) {
  const response = await page.request[method](
    path,
    data === undefined ? {} : { data },
  );

  return response.status();
}

test("a folder admin manages the members of their own folder and nothing else", async ({
  browser,
  page,
}) => {
  await page.goto("/login");

  if (new URL(page.url()).pathname === "/setup") {
    const setup = await page.request.post("/api/setup", {
      data: {
        email: "folder-admin@example.com",
        fullName: "Folder Administrator",
        organizationName: "Folder Access Test",
        password: E2E_PASSWORD,
        setupToken: e2eSetupToken,
        supportAddress: "support@example.com",
      },
    });
    expect(setup.status()).toBe(201);
    await page.goto("/dashboard");
  } else {
    await signInAsAdministrator(page);
  }

  const lead = await signUp(browser, "Client Lead", "198.51.100.91");
  const colleague = await signUp(browser, "New Colleague", "198.51.100.92");

  try {
    // The administrator puts the lead in Client Contracts and makes them
    // its folder admin.
    const added = await page.request.post(
      "/api/admin/teams/client-contracts/members",
      { data: { email: lead.email } },
    );
    expect(added.status()).toBe(200);

    const leadId = memberIdOf(
      (await added.json()) as FoldersAnswer,
      "client-contracts",
      lead.email,
    );
    expect(leadId).toBeTruthy();

    const members = `/api/admin/teams/client-contracts/members`;

    // Until then they are a plain member, and the folders routes are closed.
    expect(await statusOf(lead.page, "get", "/api/admin/teams")).toBe(403);
    expect(
      await statusOf(lead.page, "post", members, { email: colleague.email }),
    ).toBe(403);

    const promoted = await page.request.patch(`${members}/${leadId}`, {
      data: { role: "admin" },
    });
    expect(promoted.status()).toBe(200);

    const afterPromotion = (await promoted.json()) as FoldersAnswer;

    expect(afterPromotion.manageAll).toBe(true);
    expect(
      afterPromotion.teams
        .find((folder) => folder.id === "client-contracts")
        ?.members.find((member) => member.id === leadId)?.role,
    ).toBe("admin");

    // What the folder admin is told about: their folder and no other.
    const own = await lead.page.request.get("/api/admin/teams");
    expect(own.status()).toBe(200);

    const ownAnswer = (await own.json()) as FoldersAnswer;

    expect(ownAnswer.manageAll).toBe(false);
    expect(ownAnswer.teams.map((folder) => folder.id)).toEqual([
      "client-contracts",
    ]);

    // The colleague has an account and is in no folder yet. Adding them
    // would be what lets them in, so it is refused, in the very words an
    // address with no account gets.
    const notYet = await lead.page.request.post(members, {
      data: { email: colleague.email },
    });
    const nobody = await lead.page.request.post(members, {
      data: { email: `nobody-${randomUUID().slice(0, 8)}@example.com` },
    });

    expect(notYet.status()).toBe(404);
    expect(nobody.status()).toBe(404);
    expect(await notYet.json()).toEqual(await nobody.json());

    // Once an administrator has put them in a folder, the folder admin can
    // bring them into theirs: as a plain member, whatever the body asks.
    expect(
      await statusOf(page, "post", "/api/admin/teams/team-contracts/members", {
        email: colleague.email,
      }),
    ).toBe(200);

    const addedByLead = await lead.page.request.post(members, {
      data: { email: colleague.email, role: "admin" },
    });
    expect(addedByLead.status()).toBe(200);
    expect(
      ((await addedByLead.json()) as FoldersAnswer).teams
        .find((folder) => folder.id === "client-contracts")
        ?.members.find((member) => member.email === colleague.email)?.role,
    ).toBe("member");

    const colleagueId = memberIdOf(
      (await addedByLead.json()) as FoldersAnswer,
      "client-contracts",
      colleague.email,
    );
    expect(colleagueId).toBeTruthy();

    // Everything else is refused.
    for (const [method, path, data] of [
      // Another folder's members.
      [
        "post",
        "/api/admin/teams/creators-tra/members",
        { email: colleague.email },
      ],
      ["delete", `/api/admin/teams/creators-tra/members/${colleagueId}`],
      // Folder admins, their own folder's included.
      ["patch", `${members}/${colleagueId}`, { role: "admin" }],
      ["patch", `${members}/${leadId}`, { role: "member" }],
      ["delete", `${members}/${leadId}`],
      // The folders themselves.
      ["post", "/api/admin/teams", { name: "Rogue folder" }],
      ["patch", "/api/admin/teams/client-contracts", { name: "Renamed" }],
      ["delete", "/api/admin/teams/client-contracts"],
      // Accounts, roles and the rest of the administrator's settings.
      ["get", "/api/admin/people"],
      ["patch", `/api/admin/people/${leadId}`, { role: "admin" }],
      ["put", "/api/admin/settings", {}],
      ["get", "/api/admin/audit"],
    ] as const) {
      expect(
        await statusOf(lead.page, method, path, data),
        `${method} ${path}`,
      ).toBe(403);
    }

    // Settings shows them their folder, its members, and no more.
    await lead.page.goto("/settings");

    const folders = lead.page.getByRole("list", {
      exact: true,
      name: "Folders",
    });

    await expect(folders.getByText("Client Contracts")).toBeVisible();
    await expect(
      folders.getByRole("textbox", {
        name: "Email of someone to add to Client Contracts",
      }),
    ).toHaveAccessibleDescription(
      "Add a teammate who has signed in to Signer and currently belongs to another folder. Ask a Signer administrator to add anyone else.",
    );
    await expect(folders.getByText("Creators & TRA")).toHaveCount(0);
    await expect(folders.getByText("Team Contracts")).toHaveCount(0);
    await expect(
      folders.getByText("Folder admin", { exact: true }),
    ).toHaveCount(1);
    for (const name of [
      "Add folder",
      "Rename",
      "Delete",
      /Make .* folder admin/,
      /Remove .* as folder admin/,
      `Remove ${lead.email} from Client Contracts`,
    ]) {
      await expect(
        lead.page.getByRole("button", { exact: true, name }),
      ).toHaveCount(0);
    }
    await expect(
      lead.page.getByRole("heading", { name: "Organization" }),
    ).toHaveCount(0);

    // The colleague sees the folder, and none of this.
    await colleague.page.goto("/settings");
    await expect(
      colleague.page.getByRole("list", { exact: true, name: "Folders" }),
    ).toHaveCount(0);
    expect(await statusOf(colleague.page, "get", "/api/admin/teams")).toBe(403);
    expect(
      await statusOf(colleague.page, "delete", `${members}/${leadId}`),
    ).toBe(403);

    // The folder admin removes the member they added.
    await lead.page
      .getByRole("button", {
        name: `Remove ${colleague.email} from Client Contracts`,
      })
      .click();
    await expect(folders.getByText(colleague.email)).toHaveCount(0);

    // The administrator sees the badge and takes the role away.
    await page.goto("/settings");

    const clientMembers = page.getByRole("list", {
      name: "Members of Client Contracts",
    });

    await expect(
      clientMembers.getByText("Folder admin", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", {
        name: `Remove ${lead.email} as folder admin of Client Contracts`,
      })
      .click();
    await expect(
      page.getByRole("button", {
        name: `Make ${lead.email} folder admin of Client Contracts`,
      }),
    ).toBeVisible();
    await expect(
      clientMembers.getByText("Folder admin", { exact: true }),
    ).toHaveCount(0);

    // From then on the folder admin's session can do none of it.
    expect(await statusOf(lead.page, "get", "/api/admin/teams")).toBe(403);
    expect(
      await statusOf(lead.page, "post", members, { email: colleague.email }),
    ).toBe(403);
    await lead.page.goto("/settings");
    await expect(
      lead.page.getByRole("list", { exact: true, name: "Folders" }),
    ).toHaveCount(0);

    expect(await statusOf(page, "delete", `${members}/${leadId}`)).toBe(200);
  } finally {
    await lead.context.close();
    await colleague.context.close();
  }
});
