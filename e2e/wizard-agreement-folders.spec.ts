import { expect, test } from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";
import { writeSamplePdf } from "./support/sample-pdf";

test("starting an agreement in a folder files the draft there, and an admin can move it", async ({
  page,
}, testInfo) => {
  await signInAsAdministrator(page);
  const workspaceNewEnvelope = page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "New envelope" });
  await expect(workspaceNewEnvelope).toHaveAttribute("href", "/envelopes/new");
  const title = "Folder qualification agreement";
  const pdfPath = await writeSamplePdf(testInfo.outputPath("folder.pdf"));

  const folders = page.getByRole("navigation", { name: "Folders" });
  await folders.getByRole("link", { name: "Client Contracts" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Client Contracts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("link", { name: "New envelope" }).first(),
  ).toHaveAttribute("href", "/envelopes/new?folder=client-contracts");
  await workspaceNewEnvelope.click();
  await expect(page).toHaveURL(/\/envelopes\/new\?folder=client-contracts$/);
  await expect(page.getByLabel("Folder")).toHaveValue("client-contracts");
  await expect(
    page.getByRole("link", { name: "Start from a template" }),
  ).toHaveAttribute("href", "/templates?folder=client-contracts");
  await page.getByLabel("Envelope title").fill(title);
  await page.getByLabel("Upload PDF").setInputFiles(pdfPath);
  await page.getByRole("button", { name: "Next ->" }).click();
  await expect(page).toHaveURL(/\/envelopes\/[^/]+\/signers$/);
  const agreementPath = new URL(page.url()).pathname.replace(/\/signers$/, "");

  await page.goto("/dashboard?folder=client-contracts");
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const search = page.getByRole("searchbox");
  await search.fill(title);
  await search.press("Enter");
  await expect(page).toHaveURL(/folder=client-contracts&q=/);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  await page.goto("/dashboard?folder=creators-tra");
  await expect(page.getByRole("heading", { name: title })).toHaveCount(0);
  await page.goto(agreementPath);
  await page.getByRole("button", { name: "Move to folder" }).click();
  const moveDialog = page.getByRole("dialog", { name: "Move to folder" });
  await moveDialog.getByLabel("Folder").selectOption("creators-tra");
  await moveDialog.getByRole("button", { name: "Move to folder" }).click();
  const backLink = page.getByRole("link", { name: "← Creators & TRA" });
  await expect(backLink).toBeVisible();
  await backLink.click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await workspaceNewEnvelope.click();
  await page.getByRole("link", { name: "Start from a template" }).click();
  await expect(page).toHaveURL(/\/templates\?folder=creators-tra$/);
  await expect(page.getByRole("link", { name: "Send to many" })).toHaveCount(0);
  await page.getByRole("link", { name: "Use template" }).click();
  await expect(page.getByLabel("Folder")).toHaveValue("creators-tra");
  await page.getByLabel("Envelope title").fill("Folder template draft");
  await page.getByLabel("Contractor name").fill("Folder Contractor");
  await page
    .getByLabel("Contractor email")
    .fill("folder-contractor@example.com");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(/\/envelopes\/[^/]+\/review$/);
  await page.goto("/dashboard?folder=creators-tra");
  await expect(
    page.getByRole("heading", { name: "Folder template draft" }),
  ).toBeVisible();
  await testInfo.attach("Creators and TRA folder", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
