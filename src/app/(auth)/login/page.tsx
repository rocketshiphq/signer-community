import { LoginShell } from "@/components/auth/login-shell";
import { redirectIfSignedIn } from "@/lib/auth/server";
import { readSignerPortalConfig } from "@/lib/auth/signer-portal";
import { readPasswordSignInPolicy, readSsoConfig } from "@/lib/auth/sso";
import { getEnv } from "@/lib/utils/env";

type LoginPageProps = {
  searchParams?: Promise<{
    error?: string;
    token?: string;
  }>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;

  // A link from a password reset email is for this page whoever is signed
  // in, so it is shown as it is.
  if (!resolvedSearchParams?.token && !resolvedSearchParams?.error) {
    await redirectIfSignedIn();
  }

  const env = getEnv();
  const portal =
    env.auth.betterAuthUrl &&
    readSignerPortalConfig(process.env, env.appUrl, env.auth.betterAuthUrl);
  if (portal) {
    return (
      <section className="w-full max-w-md space-y-4">
        <h1 className="text-2xl font-semibold">
          Open Signer in the staff portal
        </h1>
        <p>Use your organization account and choose Team → Signer.</p>
        <a
          className="btn-primary"
          href={new URL("/signer", portal.issuer).href}
        >
          Open the staff portal
        </a>
      </section>
    );
  }

  const error = resolvedSearchParams?.error ?? null;
  const sso = readSsoConfig();
  const passwordPolicy = readPasswordSignInPolicy();

  return (
    <LoginShell
      passwordSignIn={
        passwordPolicy.enabled
          ? "on"
          : passwordPolicy.allowedEmails.length > 0
            ? "fallback"
            : "off"
      }
      resetError={error === "INVALID_TOKEN" ? error : null}
      resetToken={resolvedSearchParams?.token ?? null}
      sso={sso ? { name: sso.name } : null}
      // Anything else is single sign-on coming back without a session.
      ssoError={error && error !== "INVALID_TOKEN" ? error.slice(0, 80) : null}
    />
  );
}
