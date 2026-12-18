import { OrganizationSettings } from "@/components/settings/organization-settings";
import { SettingsShell } from "@/components/settings/settings-shell";
import { TeamsPanel } from "@/components/settings/teams-panel";
import { UpdatesPanel } from "@/components/settings/updates-panel";
import { isAdminUser } from "@/lib/auth/admin";
import { accountClosureBlock } from "@/lib/account";
import { getAuthSession } from "@/lib/auth/server";
import { getConfiguredSignerPortal } from "@/lib/auth/signer-portal-account";
import { toOrganizationSettingsView } from "@/lib/organization-settings";
import {
  getSettings,
  readStoredSettings,
  resolveSettings,
} from "@/lib/settings";
import { usesTwoFactor } from "@/lib/sign-in-security";
import { isFolderAdminUser } from "@/lib/teams";
import { getUpdateStatus } from "@/lib/software-update";

export default async function SettingsPage() {
  const session = await getAuthSession();
  const isAdmin = session ? await isAdminUser(session.user.id) : false;
  const settings = await getSettings();
  // A folder admin who is not an administrator gets the folders they are an
  // admin of and nothing else from the administrator's settings. The panel
  // asks the server for them, which decides again who is asking.
  const isFolderAdmin =
    session && !isAdmin && !settings.hosted
      ? await isFolderAdminUser(session.user.id).catch(() => false)
      : false;
  const closureBlockedReason = session
    ? await accountClosureBlock(session.user).catch(() => null)
    : null;

  return (
    <div className="space-y-8">
      <SettingsShell
        closureBlockedReason={closureBlockedReason}
        initialProfile={{
          email: session?.user.email ?? "",
          fullName: session?.user.name ?? "",
        }}
        twoFactor={{
          enabled: session ? usesTwoFactor(session.user) : false,
          required: settings.requireTwoFactor,
        }}
      />
      {isAdmin ? (
        <OrganizationSettings
          // Read fresh, not from the short-lived cache, so the form never
          // shows a value that was just replaced.
          initialSettings={toOrganizationSettingsView(
            resolveSettings(await readStoredSettings()),
          )}
        />
      ) : null}
      {isFolderAdmin ? (
        <section
          className="panel scroll-mt-6 p-6 sm:p-8"
          data-animate="enter"
          data-animate-delay="2"
          id="folders"
        >
          <div className="space-y-4">
            <p className="section-eyebrow">Folder admin</p>
            <TeamsPanel
              initialManageAll={false}
              workspaceAccess={Boolean(getConfiguredSignerPortal())}
            />
          </div>
        </section>
      ) : null}
      {isAdmin ? <UpdatesPanel initialStatus={getUpdateStatus(null)} /> : null}
    </div>
  );
}
