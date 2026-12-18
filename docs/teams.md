# Folders

Signer now grants shared agreement access through [agreement folders](agreement-folders.md). Administrators manage folder membership in **Settings → Folders**. Members can view and download sent agreements in their folders. A draft stays private to its sender, and editing and sending remain sender actions.

An administrator can make a member the **folder admin** of one folder. Folder admins can add organization colleagues before their first the staff portal sign-in and can remove plain members. On installations without the staff portal, they can add verified Signer users who already belong to a folder. See the full role permissions. [Folder admins](agreement-folders.md#folder-admins)

The existing `teams` and `team_members` tables store folder membership. The folder migration keeps historical memberships separate, so sharing a folder with a sender grants access only to agreements filed there. Older agreements appear in **Unfiled** with sender and administrator access until they are filed. `team_members.role` holds each member's role in that folder: `member`, the default, or `admin` for a folder admin.
