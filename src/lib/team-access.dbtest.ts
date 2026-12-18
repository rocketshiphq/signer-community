import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import type pg from "pg";

import { AuditExportError, exportEnvelopeAuditCsv } from "./audit-export.ts";
import { openTestDatabase } from "./db/test-database.ts";
import { DownloadAccessError, getSenderEnvelopeDownload } from "./downloads.ts";
import { resolveEnvelopeViewerAccess } from "./envelope-access.ts";
import { scheduleEnvelopeDeletion } from "./envelope-deletion.ts";
import {
  changeEnvelopeDeadline,
  changeEnvelopeReminders,
  copyEnvelopeToDraft,
  correctSentEnvelopeSigner,
  deleteDraftEnvelope,
  EnvelopeDocumentAccessError,
  EnvelopeMutationError,
  getDraftEnvelopeDocumentForUser,
  getDraftSignerStepDataForUser,
  getPrepareEnvelopeDataForUser,
  getReviewEnvelopeDataForUser,
  listAllEnvelopesForAdmin,
  listEnvelopesForUser,
  listFolderEnvelopesForUser,
  replaceDraftEnvelopeSigners,
  sendDraftEnvelope,
  voidSentEnvelope,
} from "./envelopes.ts";
import {
  ReminderMutationError,
  sendAutomaticEnvelopeReminder,
  sendManualEnvelopeNudge,
} from "./reminders.ts";
import { type EmailService } from "./services/email.ts";
import {
  createStorageService,
  type StorageService,
} from "./services/storage.ts";
import {
  addTeamMember,
  createTeam,
  deleteTeam,
  listFoldersForUser,
  moveEnvelopeToFolder,
  removeTeamMember,
  TeamError,
  updateTeam,
} from "./teams.ts";
import { saveEnvelopeAsTemplate, TemplateError } from "./templates.ts";

// Who can see and who can change an envelope once teams exist, against a
// real Postgres. The sender sees and changes their own. Someone on a team
// with them, and an administrator, see a sent envelope but change nothing,
// and nobody but the sender sees a draft. Run with `npm run test:db`.

process.env.APP_URL ??= "https://sign.example.test";

const DAY = 24 * 60 * 60;

let database: pg.Pool;
let workDir: string;
let storageService: StorageService;
const createdUsers: string[] = [];
const createdTeams: string[] = [];

type Account = { email: string; id: string };

let owner: Account;
let teammate: Account;
let outsider: Account;
// On a team of their own, which is not the sender's.
let otherTeam: Account;
let admin: Account;
let teamId: string;
let otherFolderId: string;
let otherAgreementId: string;
let unfiledAgreementId: string;
// A word only these envelopes have in their titles, so the lists can be
// narrowed to them whatever else the shared test database holds.
const marker = `team${randomUUID().slice(0, 8)}`;
const envelopes: { completed: string; draft: string; sent: string } = {
  completed: "",
  draft: "",
  sent: "",
};
let sentSignerId: string;

async function createAccount(role: "admin" | "user"): Promise<Account> {
  const id = randomUUID();
  const email = `${id}@example.test`;

  createdUsers.push(id);
  await database.query(
    `
      insert into public."user" (id, name, email, "emailVerified", role)
      values ($1, $2, $3, true, $4)
    `,
    [id, `Person ${id.slice(0, 6)}`, email, role],
  );

  return { email, id };
}

async function createEnvelope(
  ownerId: string,
  status: "completed" | "draft" | "sent",
  folderId: string | null = null,
): Promise<{ envelopeId: string; signerId: string }> {
  const envelopeId = randomUUID();
  const signerId = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const sourcePdfKey = `test/${envelopeId}.pdf`;
  const signedPdfKey = `test/${envelopeId}-signed.pdf`;

  await storageService.putObject({
    body: new Uint8Array([37, 80, 68, 70]),
    contentType: "application/pdf",
    key: sourcePdfKey,
  });

  if (status === "completed") {
    await storageService.putObject({
      body: new Uint8Array([37, 80, 68, 70, 45]),
      contentType: "application/pdf",
      key: signedPdfKey,
    });
  }

  await database.query(
    `
      insert into envelopes (
        id, user_id, title, status, source_pdf_key, source_pdf_filename,
        source_pdf_size_bytes, page_count, source_pdf_hash, sent_at,
        expires_at, completed_at, signed_pdf_key, created_at, updated_at, folder_id
      ) values (
        $1, $2, $3, $4, $5, 'contract.pdf', 4, 1, $6, $7, $8, $9, $10, $11, $11, $12
      )
    `,
    [
      envelopeId,
      ownerId,
      `Contract ${marker} ${status}`,
      status,
      sourcePdfKey,
      "a".repeat(64),
      status === "draft" ? null : now,
      status === "sent" ? now + 30 * DAY : null,
      status === "completed" ? now : null,
      status === "completed" ? signedPdfKey : null,
      // Ahead of anything else in the shared database, so these come first.
      now + 365 * DAY,
      folderId,
    ],
  );
  await database.query(
    `
      insert into signers (
        id, envelope_id, name, email, sign_order, status, signed_at
      ) values ($1, $2, 'Riley Recipient', $3, 1, $4, $5)
    `,
    [
      signerId,
      envelopeId,
      `${signerId}@example.test`,
      status === "completed"
        ? "signed"
        : status === "sent"
          ? "notified"
          : "pending",
      status === "completed" ? now : null,
    ],
  );

  return { envelopeId, signerId };
}

before(async () => {
  database = await openTestDatabase();
  globalThis.__signudocPgPool = database;
  workDir = await mkdtemp(path.join(tmpdir(), "signudoc-teams-"));
  Object.assign(process.env, {
    EMAIL_CAPTURE_DIR: path.join(workDir, "outbox"),
    EMAIL_DRIVER: "capture",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: workDir,
  });
  storageService = createStorageService();

  owner = await createAccount("user");
  teammate = await createAccount("user");
  outsider = await createAccount("user");
  otherTeam = await createAccount("user");
  admin = await createAccount("admin");

  envelopes.draft = (await createEnvelope(owner.id, "draft")).envelopeId;

  const sent = await createEnvelope(owner.id, "sent");

  envelopes.sent = sent.envelopeId;
  sentSignerId = sent.signerId;
  envelopes.completed = (
    await createEnvelope(owner.id, "completed")
  ).envelopeId;

  const actor = { email: admin.email, userId: admin.id };
  const team = await createTeam(actor, { name: `Sales ${marker}` }, database);

  teamId = team.id;
  createdTeams.push(teamId);
  await addTeamMember(actor, teamId, { email: owner.email }, database);
  await addTeamMember(actor, teamId, { email: teammate.email }, database);

  const support = await createTeam(
    actor,
    { name: `Support ${marker}` },
    database,
  );

  otherFolderId = support.id;
  createdTeams.push(support.id);
  await addTeamMember(actor, support.id, { email: owner.email }, database);
  await addTeamMember(actor, support.id, { email: otherTeam.email }, database);
  await database.query(
    "UPDATE envelopes SET folder_id = $1 WHERE id = ANY($2)",
    [teamId, Object.values(envelopes)],
  );
  otherAgreementId = (await createEnvelope(owner.id, "sent")).envelopeId;
  await moveEnvelopeToFolder(actor, otherAgreementId, otherFolderId, database);
  unfiledAgreementId = (await createEnvelope(owner.id, "sent")).envelopeId;
});

after(async () => {
  await database.query(`delete from public."user" where id = any($1)`, [
    createdUsers,
  ]);
  await database.query(`delete from teams where id = any($1)`, [createdTeams]);
  await database.end();
  await rm(workDir, { force: true, recursive: true });
});

const lists = {
  all: listAllEnvelopesForAdmin,
  mine: listEnvelopesForUser,
  team: (
    userId: string,
    filters: { limit: number; search: string },
    connection: pg.Pool,
  ) => listFolderEnvelopesForUser(userId, teamId, filters, connection),
};

async function listed(viewer: Account, list: keyof typeof lists) {
  const items = await lists[list](
    viewer.id,
    { limit: 100, search: marker },
    database,
  );

  return items.envelopes.map((item) => item.id).sort();
}

function sorted(...ids: string[]) {
  return [...ids].sort();
}

/** The account whose envelope a route acts on, as the routes decide it. */
async function actingAs(viewer: Account, envelopeId: string) {
  const access = await resolveEnvelopeViewerAccess(
    viewer.id,
    envelopeId,
    database,
  );

  return access?.ownerUserId ?? viewer.id;
}

const refusedAsNotFound = (error: unknown) =>
  (error instanceof EnvelopeMutationError ||
    error instanceof EnvelopeDocumentAccessError ||
    error instanceof DownloadAccessError ||
    error instanceof AuditExportError ||
    error instanceof ReminderMutationError ||
    error instanceof TemplateError) &&
  error.statusCode === 404;

test("the folder list isolates agreements from the same sender and keeps drafts private", async () => {
  const all = sorted(envelopes.draft, envelopes.sent, envelopes.completed);
  const sent = sorted(envelopes.sent, envelopes.completed);

  assert.deepEqual(await listed(owner, "mine"), [unfiledAgreementId]);
  assert.deepEqual(await listed(owner, "team"), all);
  assert.deepEqual(await listed(teammate, "mine"), []);
  assert.deepEqual(await listed(teammate, "team"), sent);
  assert.deepEqual(await listed(outsider, "team"), []);
  assert.deepEqual(await listed(otherTeam, "team"), []);
  assert.deepEqual(await listed(admin, "team"), sent);
  assert.deepEqual(await listed(admin, "all"), [unfiledAgreementId]);
  assert.deepEqual(
    (
      await listFolderEnvelopesForUser(
        otherTeam.id,
        otherFolderId,
        { search: marker },
        database,
      )
    ).envelopes.map((item) => item.id),
    [otherAgreementId],
  );
  for (const id of [otherAgreementId, unfiledAgreementId]) {
    assert.equal(
      await resolveEnvelopeViewerAccess(teammate.id, id, database),
      null,
    );
  }

  const { envelopes: items } = await listFolderEnvelopesForUser(
    teammate.id,
    teamId,
    { search: marker },
    database,
  );

  // Each card names its sender, who can be searched for too.
  assert.ok(items.every((item) => item.senderLabel?.includes(owner.email)));
  assert.ok(items.every((item) => item.searchableEmails.includes(owner.email)));

  const bySender = await listFolderEnvelopesForUser(
    teammate.id,
    teamId,
    { limit: 100, search: owner.email },
    database,
  );

  assert.deepEqual(bySender.envelopes.map((item) => item.id).sort(), sent);
});

test("a teammate and an administrator see a sent envelope as someone else's", async () => {
  assert.equal(
    (await resolveEnvelopeViewerAccess(owner.id, envelopes.draft, database))
      ?.viewerIsOwner,
    true,
  );

  for (const viewer of [teammate, admin]) {
    for (const envelopeId of [envelopes.sent, envelopes.completed]) {
      const access = await resolveEnvelopeViewerAccess(
        viewer.id,
        envelopeId,
        database,
      );

      assert.equal(access?.ownerUserId, owner.id);
      assert.equal(access?.viewerIsOwner, false);
      // Only an administrator may keep a thumbnail drawn for someone
      // else's envelope.
      assert.equal(access?.viewerIsAdmin, viewer === admin);
    }

    assert.equal(
      await resolveEnvelopeViewerAccess(viewer.id, envelopes.draft, database),
      null,
    );
  }

  for (const viewer of [outsider, otherTeam]) {
    for (const envelopeId of Object.values(envelopes)) {
      assert.equal(
        await resolveEnvelopeViewerAccess(viewer.id, envelopeId, database),
        null,
      );
    }
  }
});

test("finished files and the audit trail follow the same rule", async () => {
  for (const viewer of [owner, teammate, admin]) {
    const download = await getSenderEnvelopeDownload(
      await actingAs(viewer, envelopes.completed),
      envelopes.completed,
      "signed",
      { database },
    );

    assert.equal(download.envelopeId, envelopes.completed);

    const csv = await exportEnvelopeAuditCsv(
      await actingAs(viewer, envelopes.sent),
      envelopes.sent,
      database,
    );

    assert.ok(csv.fileName.length > 0);
  }

  for (const viewer of [outsider, otherTeam]) {
    await assert.rejects(
      getSenderEnvelopeDownload(
        await actingAs(viewer, envelopes.completed),
        envelopes.completed,
        "signed",
        { database },
      ),
      refusedAsNotFound,
    );
    await assert.rejects(
      exportEnvelopeAuditCsv(
        await actingAs(viewer, envelopes.sent),
        envelopes.sent,
        database,
      ),
      refusedAsNotFound,
    );
  }

  await assert.rejects(
    exportEnvelopeAuditCsv(
      await actingAs(teammate, envelopes.draft),
      envelopes.draft,
      database,
    ),
    refusedAsNotFound,
  );
});

test("nobody but the sender changes an envelope", async () => {
  for (const viewer of [teammate, admin, outsider]) {
    const sender = { senderEmail: viewer.email, senderName: "Someone" };

    await assert.rejects(
      voidSentEnvelope(viewer.id, envelopes.sent, sender, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      changeEnvelopeDeadline(
        viewer.id,
        envelopes.sent,
        { expiresInDays: 7, senderEmail: viewer.email },
        { database },
      ),
      refusedAsNotFound,
    );
    await assert.rejects(
      changeEnvelopeReminders(viewer.id, envelopes.sent, 3, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      sendManualEnvelopeNudge(viewer.id, envelopes.sent, sender, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      correctSentEnvelopeSigner(
        viewer.id,
        envelopes.sent,
        sentSignerId,
        { name: "Someone Else" },
        sender,
        { database },
      ),
      refusedAsNotFound,
    );
    await assert.rejects(
      copyEnvelopeToDraft(viewer.id, envelopes.sent, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      saveEnvelopeAsTemplate(
        viewer.id,
        envelopes.sent,
        { name: "Mine now" },
        { database },
      ),
      refusedAsNotFound,
    );
    await assert.rejects(
      getDraftEnvelopeDocumentForUser(viewer.id, envelopes.sent, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      replaceDraftEnvelopeSigners(
        viewer.id,
        envelopes.draft,
        { signers: [{ email: "x@example.test", name: "X" }] },
        database,
      ),
      refusedAsNotFound,
    );
    await assert.rejects(
      sendDraftEnvelope(viewer.id, envelopes.draft, sender, { database }),
      refusedAsNotFound,
    );
    await assert.rejects(
      deleteDraftEnvelope(viewer.id, envelopes.draft, { database }),
      refusedAsNotFound,
    );
    assert.equal(
      await getDraftSignerStepDataForUser(viewer.id, envelopes.draft, database),
      null,
    );
    assert.equal(
      await getPrepareEnvelopeDataForUser(viewer.id, envelopes.draft, {
        database,
      }),
      null,
    );
    assert.equal(
      await getReviewEnvelopeDataForUser(viewer.id, envelopes.draft, database),
      null,
    );
  }

  // Only the sender or an administrator may ask for a finished envelope to
  // be deleted (envelope-deletion.ts); seeing it through a team is not
  // enough.
  await assert.rejects(
    scheduleEnvelopeDeletion(
      envelopes.completed,
      { actor: { email: teammate.email, userId: teammate.id } },
      { database },
    ),
    refusedAsNotFound,
  );

  const state = await database.query<{ id: string; status: string }>(
    `select id, status from envelopes where id = any($1)`,
    [[envelopes.draft, envelopes.sent, envelopes.completed]],
  );

  assert.deepEqual(
    Object.fromEntries(state.rows.map((row) => [row.id, row.status])),
    {
      [envelopes.completed]: "completed",
      [envelopes.draft]: "draft",
      [envelopes.sent]: "sent",
    },
  );

  const signer = await database.query<{ name: string; status: string }>(
    `select name, status from signers where id = $1`,
    [sentSignerId],
  );

  assert.deepEqual(signer.rows[0], {
    name: "Riley Recipient",
    status: "notified",
  });
});

test("only an administrator changes teams, and every change is in the install's audit trail", async () => {
  await assert.rejects(
    createTeam(
      { email: owner.email, userId: owner.id },
      { name: `Rogue ${marker}` },
      database,
    ),
    (error: unknown) => error instanceof TeamError && error.statusCode === 403,
  );
  await assert.rejects(
    createTeam(
      { email: admin.email, userId: admin.id },
      { name: `sales ${marker}` },
      database,
    ),
    (error: unknown) => error instanceof TeamError && error.statusCode === 409,
  );

  const actor = { email: admin.email, userId: admin.id };
  const second = await createTeam(actor, { name: `Legal ${marker}` }, database);

  createdTeams.push(second.id);
  await updateTeam(
    actor,
    second.id,
    { name: `Legal team ${marker}` },
    database,
  );
  await addTeamMember(actor, second.id, { email: outsider.email }, database);
  assert.deepEqual(
    (await listFoldersForUser(outsider.id, database)).map((team) => team.id),
    [second.id],
  );
  await removeTeamMember(actor, second.id, outsider.id, database);
  await deleteTeam(actor, second.id, database);

  const events = await database.query<{ event: string }>(
    `
      select event from system_audit_events
      where metadata->>'teamId' = $1
      order by sequence
    `,
    [second.id],
  );

  assert.deepEqual(
    events.rows.map((row) => row.event),
    [
      "team_created",
      "team_updated",
      "team_member_added",
      "team_member_removed",
      "team_deleted",
    ],
  );
});

test("taking someone off the team takes away what they could see", async () => {
  const actor = { email: admin.email, userId: admin.id };

  await removeTeamMember(actor, teamId, teammate.id, database);

  try {
    assert.deepEqual(await listed(teammate, "team"), []);
    assert.equal(
      await resolveEnvelopeViewerAccess(teammate.id, envelopes.sent, database),
      null,
    );
  } finally {
    await addTeamMember(actor, teamId, { email: teammate.email }, database);
  }
});

test("a former member cannot change reminders on an agreement they sent", async () => {
  const actor = { email: admin.email, userId: admin.id };
  await removeTeamMember(actor, teamId, owner.id, database);
  try {
    await assert.rejects(
      changeEnvelopeReminders(owner.id, envelopes.sent, null, { database }),
      refusedAsNotFound,
    );
  } finally {
    await addTeamMember(actor, teamId, { email: owner.email }, database);
  }
});

test("only administrators move agreements and a move takes effect on existing links", async () => {
  const actor = { email: admin.email, userId: admin.id };
  await assert.rejects(
    moveEnvelopeToFolder(
      { email: owner.email, userId: owner.id },
      envelopes.sent,
      otherFolderId,
      database,
    ),
    (error: unknown) => error instanceof TeamError && error.statusCode === 403,
  );
  await assert.rejects(
    deleteTeam(actor, teamId, database),
    (error: unknown) => error instanceof TeamError && error.statusCode === 409,
  );
  await moveEnvelopeToFolder(actor, envelopes.sent, otherFolderId, database);
  try {
    assert.equal(
      await resolveEnvelopeViewerAccess(teammate.id, envelopes.sent, database),
      null,
    );
    assert.equal(
      (
        await resolveEnvelopeViewerAccess(
          otherTeam.id,
          envelopes.sent,
          database,
        )
      )?.folderId,
      otherFolderId,
    );
    const { rows } = await database.query(
      `SELECT metadata FROM system_audit_events
       WHERE event = 'envelope_folder_changed' AND metadata->>'envelopeId' = $1`,
      [envelopes.sent],
    );
    assert.equal(rows[0]?.metadata.fromFolderId, teamId);
    assert.equal(rows[0]?.metadata.toFolderId, otherFolderId);
  } finally {
    await moveEnvelopeToFolder(actor, envelopes.sent, teamId, database);
  }
});

test("a copied agreement stays in its folder and cannot become a personal template", async () => {
  const copy = await copyEnvelopeToDraft(owner.id, envelopes.sent, {
    database,
    storageService,
  });
  assert.equal(
    (await resolveEnvelopeViewerAccess(owner.id, copy.id, database))?.folderId,
    teamId,
  );
  await assert.rejects(
    saveEnvelopeAsTemplate(
      owner.id,
      envelopes.sent,
      { name: "Private agreement" },
      { database, storageService },
    ),
    (error: unknown) =>
      error instanceof TemplateError && error.statusCode === 409,
  );
});

test("a former folder member cannot delete a draft or send a manual reminder", async () => {
  const actor = { email: admin.email, userId: admin.id };
  const sender = { senderEmail: owner.email, senderName: "Sender" };
  const folder = await createTeam(
    actor,
    { name: `Restricted ${marker}` },
    database,
  );
  createdTeams.push(folder.id);
  await addTeamMember(actor, folder.id, { email: owner.email }, database);

  const draft = await createEnvelope(owner.id, "draft", folder.id);
  const sent = await createEnvelope(owner.id, "sent", folder.id);
  const nowUnixTimestamp = Math.floor(Date.now() / 1000);
  await changeEnvelopeReminders(owner.id, sent.envelopeId, 1, { database });
  await database.query(
    "update signers set last_notified_at = $1 where id = $2",
    [nowUnixTimestamp - DAY, sent.signerId],
  );
  const signerState = () =>
    database.query(
      `select signing_token_hash, last_notified_at, last_nudged_at
       from signers where id = $1`,
      [sent.signerId],
    );
  const before = (await signerState()).rows;
  const reminders: string[] = [];
  const emailService: EmailService = {
    async send(message) {
      reminders.push(message.template);
      return { accepted: [message.to], rejected: [] };
    },
    async sendBatch() {
      throw new Error("Unexpected batch email");
    },
  };
  const reminderOptions = { database, emailService, nowUnixTimestamp };

  await removeTeamMember(actor, folder.id, owner.id, database);

  await assert.rejects(
    deleteDraftEnvelope(owner.id, draft.envelopeId, {
      database,
      storageService,
    }),
    refusedAsNotFound,
  );
  assert.equal(
    (
      await database.query("select id from envelopes where id = $1", [
        draft.envelopeId,
      ])
    ).rowCount,
    1,
  );
  assert.equal(
    (await storageService.headObject(`test/${draft.envelopeId}.pdf`)).exists,
    true,
  );

  await assert.rejects(
    sendManualEnvelopeNudge(owner.id, sent.envelopeId, sender, reminderOptions),
    refusedAsNotFound,
  );
  assert.deepEqual((await signerState()).rows, before);
  assert.deepEqual(reminders, []);

  assert.equal(
    await sendAutomaticEnvelopeReminder(sent.envelopeId, reminderOptions),
    true,
  );
  assert.deepEqual(reminders, ["automatic_reminder"]);

  await addTeamMember(actor, folder.id, { email: owner.email }, database);
  await sendManualEnvelopeNudge(owner.id, sent.envelopeId, sender, {
    ...reminderOptions,
    nowUnixTimestamp: nowUnixTimestamp + DAY,
  });
  assert.deepEqual(reminders, ["automatic_reminder", "manual_nudge"]);

  await deleteDraftEnvelope(owner.id, draft.envelopeId, {
    database,
    storageService,
  });
  assert.equal(
    (await storageService.headObject(`test/${draft.envelopeId}.pdf`)).exists,
    false,
  );
});
