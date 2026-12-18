import { expect, type FrameLocator, type Page } from "@playwright/test";

export async function handleSigningConsent(
  page: Page | FrameLocator,
  dialogName = "Before you sign",
) {
  const consent = page.getByRole("dialog", { name: dialogName });

  if (process.env.SIGNUDOC_DIRECT_SIGNING === "1") {
    await expect(consent).toBeHidden();
    return;
  }

  const continueButton = consent.getByRole("button", {
    name: "Agree and continue",
  });
  await expect(continueButton).toBeDisabled();
  await consent
    .getByRole("checkbox", {
      name: "I agree to use electronic records and signatures",
    })
    .check();
  await continueButton.click();
  await expect(consent).toBeHidden();
}
