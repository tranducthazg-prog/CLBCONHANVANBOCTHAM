# Security Specification — USSH Chess Club Firestore

## 1. Data Invariants
1. **Primary Admin Authority**: Only `2656120064@hcmussh.edu.vn` with `email_verified == true` can read the full `/authorizedEmails` collection or create/update/delete entries inside it. The primary admin document cannot be deleted.
2. **Admin-Only Mutations**: Only the primary admin or a verified email listed in `/authorizedEmails` with `role == 'admin'` can create, update, or delete players, player contacts, tournaments, participants, rounds, matches, standings, or counters.
3. **PII Isolation**: Player `email` and `studentId` (MSSV) are stored exclusively in `/playerContacts/{playerId}` and readable only by Admins. Public `/players/{playerId}` contains no email or MSSV.
4. **Draft Secrecy**: Unpublished rounds (`status == 'draft'`) and unpublished matches (`isPublished == false`) are readable only by Admins.
5. **Strict Schema & Bounds**: Every write validates exact keys (`hasAll` + `hasOnly`), field types, string sizes, enum values, positive integer bounds, and server timestamps (`request.time`).
6. **Immutable Anchors**: `id`, `tournamentId`, `playerId`, `createdAt`, and `email` (on `authorizedEmails`) cannot change on update.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unverified Primary Admin Spoof**: `auth.token = { email: '2656120064@hcmussh.edu.vn', email_verified: false }` attempts to write `/authorizedEmails/...`.
2. **Viewer Self-Escalation**: A viewer attempts to update their own `/authorizedEmails/{emailKey}` `role` from `'viewer'` to `'admin'`.
3. **Secondary Admin Whitelist Hijack**: A secondary admin (`role == 'admin'`, not primary) attempts to create/list/delete `/authorizedEmails`.
4. **Primary Admin Deletion**: Even primary admin attempts to delete their own `/authorizedEmails/2656120064_ahcmussh_dedu_dvn` doc.
5. **Anonymous Write**: Unauthenticated request attempts to create `/tournaments/1`.
6. **Viewer Read PII**: Non-admin or anonymous user attempts to `get` or `list` `/playerContacts`.
7. **Shadow Field Injection**: Admin attempts to create `/players/1` with extra ghost field `isVerified: true`.
8. **Invalid ID Poisoning**: Admin attempts to write `/players/bad$id!!` or 200-char doc ID.
9. **Viewer Reads Draft Pairings**: Non-admin attempts to read `/tournaments/1/rounds/1` where `status == 'draft'`, or list `/tournaments/1/matches` without `isPublished == true`.
10. **Forged Timestamp**: Admin writes `/tournaments/1` with client `updatedAt` instead of `request.time`.
11. **Value Poisoning on Match Result**: Admin updates `/tournaments/1/matches/1` with `result: 'win-all'` or 1000-char `notes`.
12. **Orphaned Participant**: Admin creates `/tournaments/999/participants/1` when `/tournaments/999` does not exist.
