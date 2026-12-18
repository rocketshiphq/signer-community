"use client";

import { useEffect, useState, type FormEvent } from "react";

import { ShellButton } from "@/components/shared/form-shell";
import type { Team, TeamMember } from "@/lib/teams";

// Folder membership in Settings. An administrator sees every folder and
// changes all of it. A folder admin sees only the folders they are an admin
// of, and adds and removes their plain members: nothing else here is theirs.
// The server decides which of the two the reader is on every answer, and
// refuses whatever is not theirs to change; this only decides what to show.

const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";

type TeamsResponse = {
  error?: string;
  manageAll?: boolean;
  teams?: Team[];
} | null;

type TeamsPanelProps = {
  /**
   * How the panel is drawn until the first answer arrives: with the
   * administrator's controls, or as the short list a folder admin gets.
   */
  initialManageAll?: boolean;
  workspaceAccess?: boolean;
};

export function TeamsPanel({
  initialManageAll = true,
  workspaceAccess = false,
}: TeamsPanelProps) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [manageAll, setManageAll] = useState(initialManageAll);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [newName, setNewName] = useState("");
  const [memberEmails, setMemberEmails] = useState<Record<string, string>>({});
  // Until the first list arrives, no change is sent: its answer could land
  // before the list and then be overwritten by it, hiding the change.
  const loading = teams === null && error === null;

  useEffect(() => {
    const controller = new AbortController();

    fetch("/api/admin/teams", { signal: controller.signal })
      .then(async (response) => {
        const payload = (await response
          .json()
          .catch(() => null)) as TeamsResponse;

        if (!response.ok || !payload?.teams) {
          setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
          return;
        }

        setTeams(payload.teams);
        setManageAll(payload.manageAll === true);
      })
      .catch((loadError: unknown) => {
        if (!(
          loadError instanceof DOMException && loadError.name === "AbortError"
        )) {
          setError(GENERIC_ERROR_MESSAGE);
        }
      });

    return () => controller.abort();
  }, []);

  /** Sends one change, and shows the list as it stands after it. */
  async function change(
    path: string,
    method: "DELETE" | "PATCH" | "POST",
    body?: unknown,
  ): Promise<boolean> {
    if (pending || loading) {
      return false;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch(path, {
        ...(body === undefined
          ? {}
          : {
              body: JSON.stringify(body),
              headers: { "content-type": "application/json" },
            }),
        method,
      });
      const payload = (await response
        .json()
        .catch(() => null)) as TeamsResponse;

      if (!response.ok || !payload?.teams) {
        setError(payload?.error ?? GENERIC_ERROR_MESSAGE);
        return false;
      }

      setTeams(payload.teams);
      setManageAll(payload.manageAll === true);
      return true;
    } catch {
      setError(GENERIC_ERROR_MESSAGE);
      return false;
    } finally {
      setPending(false);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (
      await change("/api/admin/teams", "POST", {
        name: newName,
      })
    ) {
      setNewName("");
    }
  }

  async function handleAddMember(
    event: FormEvent<HTMLFormElement>,
    team: Team,
  ) {
    event.preventDefault();

    if (
      await change(
        `/api/admin/teams/${encodeURIComponent(team.id)}/members`,
        "POST",
        { email: memberEmails[team.id] ?? "" },
      )
    ) {
      setMemberEmails((current) => ({ ...current, [team.id]: "" }));
    }
  }

  async function handleRename(team: Team) {
    const name = window.prompt("New name for the folder", team.name);

    if (name === null || name.trim() === team.name) {
      return;
    }

    await change(`/api/admin/teams/${encodeURIComponent(team.id)}`, "PATCH", {
      name,
    });
  }

  async function handleDelete(team: Team) {
    if (
      !window.confirm(
        `Delete the folder "${team.name}"? Only empty folders can be deleted.`,
      )
    ) {
      return;
    }

    await change(`/api/admin/teams/${encodeURIComponent(team.id)}`, "DELETE");
  }

  function handleRole(team: Team, member: TeamMember) {
    return change(
      `/api/admin/teams/${encodeURIComponent(team.id)}/members/${encodeURIComponent(member.id)}`,
      "PATCH",
      { role: member.role === "admin" ? "member" : "admin" },
    );
  }

  return (
    <div
      className={
        manageAll ? "space-y-5 border-t border-(--border) pt-8" : "space-y-5"
      }
    >
      <div className="space-y-2">
        <h3 className="text-lg font-extrabold tracking-[-0.02em] text-(--fg)">
          Folders
        </h3>
        <p className="max-w-2xl text-sm leading-6 text-(--secondary)">
          {manageAll
            ? "Members see sent and completed agreements in their folders. Drafts stay private to their sender. Administrators can manage folder access and see every sent agreement. A folder admin can add and remove members of their own folder."
            : "You can manage members in the folders below. Members see sent and completed agreements in their folders. Drafts stay private to their sender."}
        </p>
      </div>

      {error ? (
        <div className="notice notice-danger" role="alert">
          {error}
        </div>
      ) : null}

      {manageAll ? (
        <form
          className="well grid gap-3 p-4 sm:grid-cols-[1fr_auto] sm:items-end"
          onSubmit={handleCreate}
        >
          <label className="grid gap-1.5">
            <span className="text-[0.8125rem] font-semibold text-(--secondary)">
              Folder name
            </span>
            <input
              className="field-input"
              disabled={pending || loading}
              maxLength={80}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Client Contracts"
              type="text"
              value={newName}
            />
          </label>
          <ShellButton
            disabled={pending || loading || newName.trim().length === 0}
            type="submit"
          >
            Add folder
          </ShellButton>
        </form>
      ) : null}

      {teams === null && !error ? (
        <p className="text-sm text-(--secondary)">Loading folders...</p>
      ) : null}

      {teams && teams.length === 0 ? (
        <p className="text-sm text-(--secondary)">
          {manageAll
            ? "No folders yet."
            : "You are not a folder admin of any folder now."}
        </p>
      ) : null}

      {teams && teams.length > 0 ? (
        <ul aria-label="Folders" className="space-y-3">
          {teams.map((team) => (
            <li className="well space-y-3 p-4" key={team.id}>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <p className="truncate text-[0.9375rem] font-bold text-(--fg)">
                    {team.name}
                  </p>
                </div>
                {manageAll ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      className="btn-quiet"
                      disabled={pending}
                      onClick={() => void handleRename(team)}
                      type="button"
                    >
                      Rename
                    </button>
                    <button
                      className="btn-quiet btn-quiet-danger"
                      disabled={pending}
                      onClick={() => void handleDelete(team)}
                      type="button"
                    >
                      Delete
                    </button>
                  </div>
                ) : null}
              </div>

              {team.members.length > 0 ? (
                <ul
                  aria-label={`Members of ${team.name}`}
                  className="space-y-2"
                >
                  {team.members.map((member) => (
                    <li
                      className="flex flex-col gap-2 rounded-xl bg-white px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                      key={member.id}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-sm text-(--fg)">
                          {member.name}{" "}
                          <span className="text-(--secondary)">
                            {member.email}
                          </span>
                        </span>
                        {member.role === "admin" ? (
                          <span className="pill pill-accent shrink-0">
                            Folder admin
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 flex-wrap gap-2">
                        {manageAll ? (
                          <button
                            aria-label={
                              member.role === "admin"
                                ? `Remove ${member.email} as folder admin of ${team.name}`
                                : `Make ${member.email} folder admin of ${team.name}`
                            }
                            className="btn-quiet"
                            disabled={pending}
                            onClick={() => void handleRole(team, member)}
                            type="button"
                          >
                            {member.role === "admin"
                              ? "Remove folder admin"
                              : "Make folder admin"}
                          </button>
                        ) : null}
                        {/* Taking a folder admin out of the folder is an
                            administrator's to do. */}
                        {manageAll || member.role !== "admin" ? (
                          <button
                            aria-label={`Remove ${member.email} from ${team.name}`}
                            className="btn-quiet btn-quiet-danger"
                            disabled={pending}
                            onClick={() =>
                              void change(
                                `/api/admin/teams/${encodeURIComponent(team.id)}/members/${encodeURIComponent(member.id)}`,
                                "DELETE",
                              )
                            }
                            type="button"
                          >
                            Remove
                          </button>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-(--secondary)">No members yet.</p>
              )}

              {!manageAll ? (
                <p
                  className="text-sm text-(--secondary)"
                  id={`folder-member-help-${team.id}`}
                >
                  {workspaceAccess
                    ? "Enter a teammate’s organization email. They can open Signer in the staff portal using that Google account."
                    : "Add a teammate who has signed in to Signer and currently belongs to another folder. Ask a Signer administrator to add anyone else."}
                </p>
              ) : null}
              <form
                className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(event) => void handleAddMember(event, team)}
              >
                <input
                  aria-describedby={
                    manageAll ? undefined : `folder-member-help-${team.id}`
                  }
                  aria-label={`Email of someone to add to ${team.name}`}
                  className="field-input sm:max-w-xs"
                  disabled={pending}
                  onChange={(event) =>
                    setMemberEmails((current) => ({
                      ...current,
                      [team.id]: event.target.value,
                    }))
                  }
                  placeholder={
                    workspaceAccess && !manageAll
                      ? "name@staff.example.org"
                      : "name@example.com"
                  }
                  type="email"
                  value={memberEmails[team.id] ?? ""}
                />
                <button
                  className="btn-quiet"
                  disabled={
                    pending || (memberEmails[team.id] ?? "").trim() === ""
                  }
                  type="submit"
                >
                  Add member
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
