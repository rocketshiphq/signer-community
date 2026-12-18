# Agreement folders

Staff open **Client Contracts**, **Team Contracts**, or **Creators & TRA** before starting an agreement. The agreement is saved in that folder automatically, and folder membership controls who can open it. An administrator can access all three folders and manage membership under **Settings → Folders**. An administrator can also make a member the [folder admin](#folder-admins) of a single folder, who then adds and removes that folder's members.

Dropbox Sign uses team roles to control in-app access to agreements. Dropbox storage supports restricted folders whose contents inherit the folder's permissions. Signer uses that folder behavior inside the agreement dashboard. [Dropbox Sign team roles](https://help.dropbox.com/account-access/team-roles-and-permissions-dropbox-sign) · [Dropbox restricted folders](https://help.dropbox.com/share/restrict-folder-access)

## Implementation

1. Add a folder reference to agreements and reuse the existing membership records. Create the three folders with no automatic grants. Existing agreements start in **Unfiled**, visible to their sender and, once sent, administrators.
2. Show each staff member the folders they can access. Preserve the current folder while searching or paging through agreements. Start a PDF upload or a single agreement from a template in the current folder, and keep copies in the original folder. Existing bulk and API integrations can continue creating unfiled agreements.
3. Enforce membership in dashboard queries, direct agreement pages, original and signed PDFs, thumbnails, and audit exports. Members can read sent agreements in their folder. Drafts and sender actions remain limited to the sender, and removing membership also revokes access to agreements they sent there. Recipient signing links keep their own permissions.
4. Let administrators file or move agreements one at a time from the agreement page. A folder admin can do the same between folders they are an admin of. Record who moved the agreement and the source and destination. Prevent deletion of folders that contain agreements.
5. Let staff open Signer through the staff portal using their Google Workspace account. Grant access to agreements by adding them to the relevant folders in Signer. A new member's Signer account is verified on their first successful the staff portal sign-in.
6. Verify two disjoint memberships with agreements from the same sender. Check list, search, direct URLs, files, audit, copy, move, and membership removal before letting staff use real agreements.

## Folder admins

An administrator can make a member of a folder its **folder admin** under **Settings → Folders**. The role belongs to that one folder. Someone who is the folder admin of **Client Contracts** and **Team Contracts** has no access to **Creators & TRA** unless they are also added there.

A folder admin can, in a folder where they hold the role:

- add colleagues using their `@staff.example.org` Google Workspace address, including colleagues who have never used Signer, and remove plain members;
- read the folder's sent and completed agreements, as every member can;
- move an agreement from one folder they are an admin of to another, and file their own unfiled agreement into one.

A folder admin cannot:

- create, rename, or delete a folder;
- make someone a folder admin, remove that role, or remove another folder admin from the folder;
- add external addresses or grant access to an unverified local account that already uses a Workspace address;
- open a folder they are not a member of, or change who is in it;
- move an agreement into or out of a folder they are not an admin of;
- read another person's draft or unfiled agreement, or see **Everyone's unfiled**;
- change an account's role or any organization setting.

In Settings, a folder admin who is not an administrator sees a **Folders** section listing only the folders they are an admin of. When a folder admin tries to add an address they are not allowed to add, Signer gives the same answer whatever the reason, so the answer does not reveal which addresses have an account. Each such attempt is written to the security log under the folder admin's name, and a folder admin can make 20 add attempts in 10 minutes.

On installations without the staff portal, folder admins can add a person with a verified Signer account who already belongs to a folder.

Signer checks the role against the database on every request, so removing it takes effect immediately. The Security log records who added or removed each member, and who made or removed each folder admin.

|                                                                      | Administrator                                   | Folder admin (own folder)                                                       | Member |
| -------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------- | ------ |
| Read sent and completed agreements in the folder                     | Yes                                             | Yes                                                                             | Yes    |
| Read another person's draft                                          | No                                              | No                                                                              | No     |
| Add a member                                                         | Existing Signer accounts or new Workspace staff | Workspace staff through the staff portal, or verified members on other installs | No     |
| Remove a plain member                                                | Yes                                             | Yes                                                                             | No     |
| Make or remove a folder admin, remove a folder admin from the folder | Yes                                             | No                                                                              | No     |
| Create, rename, or delete folders                                    | Yes                                             | No                                                                              | No     |
| Move an agreement                                                    | Any sent agreement, any folder                  | Between folders they are an admin of, plus their own unfiled agreements         | No     |
| Open folders they are not in, and Everyone's unfiled                 | Yes                                             | No                                                                              | No     |
| Organization settings and account roles                              | Yes                                             | No                                                                              | No     |

## Rollout

Apply the database migrations with the matching Signer release and update the staff portal. The folder admin migration (`20261128100000_folder_admins.sql`) must be applied **before** the new release serves any traffic. Folder requests read `team_members.role`. Grant folder membership in Signer and file existing agreements only after confirming their destination. Check access from accounts in separate folders before announcing the feature. Once agreements are filed, a rollback must retain folder authorization.

Before removing someone from a folder, have them finish any drafts the team still needs. Drafts remain private to their sender, and a former member cannot resume a draft in that folder unless access is restored.

Personal templates can start agreements in a folder. Saving a filed agreement as a personal template is disabled because the resulting PDF would have separate access. Copies made with **Copy to draft** stay in the original folder.

Google Drive filing uses a single destination. Enable it only if that destination is restricted to people approved to see agreements across all folders.
