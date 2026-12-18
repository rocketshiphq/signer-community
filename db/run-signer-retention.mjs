const appUrl = process.env.APP_URL;
const secret = process.env.RETENTION_JOB_SECRET;
if (!appUrl?.startsWith("https://") || !secret) {
  throw new Error("Configure Signer's HTTPS origin and retention secret.");
}

for (const task of ["retention", "webhooks"]) {
  try {
    const response = await fetch(new URL(`/api/internal/${task}`, appUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      redirect: "error",
      signal: AbortSignal.timeout(150_000),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) {
      console.log(`Signer ${task} completed (HTTP ${response.status}).`);
    } else {
      console.error(`Signer ${task} returned HTTP ${response.status}.`);
      process.exitCode = 1;
    }
  } catch {
    console.error(`Signer ${task} could not be reached.`);
    process.exitCode = 1;
  }
}
