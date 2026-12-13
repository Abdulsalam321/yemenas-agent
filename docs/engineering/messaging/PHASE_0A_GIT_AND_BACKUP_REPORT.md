# Phase 0A — Git Baseline & Secure Backup Verification Report (Revalidated)

**Document:** `docs/engineering/messaging/PHASE_0A_GIT_AND_BACKUP_REPORT.md`  
**Phase:** `Phase 0A (Pre-Coding Safety Gate — Revalidated)`  
**Date:** `2026-11-23`  
**Status:** **`PASSED — COMPILING BASELINE & SECURE OUTSIDE-HTDOCS BACKUP VERIFIED`**

---

## 1. Live Database Process Isolation & Quiescence Check

Before creating the filesystem backup of the persistent database (`PGLITE_DATA_DIR=./.data/yamna-pg`, resolved inside `apps/api` to `c:\xampp\htdocs\the end\apps\api\.data\yamna-pg`):
- Stopped the running development API daemon (`npm --workspace=@yamna/api run dev`, `task-2863`) so no process could hold open PGlite file handles or hot-reload Migration `008` against the user's persistent database.
- Verified TCP port `4000` had zero listeners (`netstat -ano | Select-String ":4000"` returned empty, exit code `0`).

---

## 2. Apache Web-Exposure Audit & Secure Backup Relocation Outside `htdocs`

### 2.1 Apache Security Finding (Remediated ✓)
Inspection of `C:\xampp\apache\conf\httpd.conf` (lines `252`–`278`) and running processes established:
- Apache (`httpd`, 2 active processes) serves `DocumentRoot "C:/xampp/htdocs"` with `Options Indexes FollowSymLinks Includes ExecCGI`, `Require all granted`, and no `.htaccess` restriction in `C:\xampp\htdocs` or `C:\xampp\htdocs\yamna-backups`.
- Therefore, the initial backup location `C:\xampp\htdocs\yamna-backups\2026-11-23-phase0a` **was directly web-servable and directory-listable via Apache**.
- **Remediation:** Copied the complete backup strictly outside `htdocs` to `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg`, verified all file counts, byte sizes, and SHA-256 hashes against both the original copy and the live persistent DB (`0` mismatches), and after explicit human approval removed `C:\xampp\htdocs\yamna-backups` (`Test-Path` confirmed `False`).

### 2.2 Relocated Backup Verification Evidence (`PASSED`)

| Verification Item | Result / Evidence |
| :--- | :--- |
| **Source Persistent Database** | `c:\xampp\htdocs\the end\apps\api\.data\yamna-pg` (`DATABASE_DRIVER=pglite` per `.env`) |
| **Secure Backup Location (Outside `htdocs`)** | `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\yamna-pg` |
| **SHA-256 Manifest Location** | `C:\Users\DigitalPoint\yamna-backups\2026-11-23-phase0a\SHA256SUMS.txt` |
| **Legacy Exposed `htdocs` Backup Removed** | `C:\xampp\htdocs\yamna-backups` removed after verification & approval (`Test-Path === False`) |
| **File Counts (Old vs. New vs. Live)** | `1,211` === `1,211` === `1,211` |
| **Total Byte Sizes (Old vs. New vs. Live)** | `30,971,305` === `30,971,305` === `30,971,305` (`~29.54 MB`) |
| **SHA-256 Mismatches (Old vs. New)** | **`0`** (`1,211 / 1,211` exact matches) |
| **SHA-256 Mismatches (Live Persistent DB vs. New)** | **`0`** (`1,211 / 1,211` exact matches — persistent DB untouched) |
| **Logical Recovery Test (Isolated Temp Copy)** | Booted isolated `%TEMP%\yamna-backup-verify-20261123` clone in `@electric-sql/pglite` (`PostgreSQL 16.4`), verified `001`–`007`, row counts (`users: 3`, `posts: 2`, `direct_messages: 6`, `auth_rate_limits: 4`, `notifications: 10`), `direct_messages` pre-flight (`max_body_len: 6`, `self_msgs: 0`, `empty_body: 0`), and `information_schema` parity (`exit code: 0`). |

---

## 3. Non-Destructive Git Baseline Recovery & Restored-File Provenance (`PASSED`)

### 3.1 Phase 2A Working-Tree Recovery Snapshot (Created Before Any Recovery Action)
- Complete 11-file Phase 2A working-tree snapshot stored outside `htdocs` at `C:\Users\DigitalPoint\yamna-recovery\2026-11-23-phase2a-working-tree` (`SHA256SUMS.txt` verified: `11/11` files, **`0`** SHA-256 mismatches before and after Git recovery).

### 3.2 Cryptographic Provenance of Restored `apps/api/src/kernel/rate-limit.service.ts`
- **Root Cause:** `apps/api/src/kernel/rate-limit.service.ts` was truncated to `1 byte` (`0x0a`) at `2026-11-23 01:52:41 AM` prior to `git init`, causing initial commit `117f17b` to capture the 1-byte file.
- **Verifiable Source:** Extracted verbatim `192` lines (`6,605` bytes LF, SHA-256 `DFF8B05A3B80C15786C636EA5AE1E1254A61BCC3A5BAA5D79D28FC7026FD29C4`) from immutable session transcript `transcript_full.jsonl` (`step_index: 3277`, `2026-11-22T22:32:41Z` / `2026-11-23 01:32:41 +03:00`).
- **Independent Cryptographic Build Proof:** Compiled in memory via `typescript@5.6.3` `ts.createProgram` with `apps/api/tsconfig.build.json` and compared against pre-corruption build artifacts (`LastWriteTime: 2026-11-22 11:32:02 PM`):
  - `dist/kernel/rate-limit.service.js`: disk SHA-256 === emitted SHA-256 = `412CCDD372877B1856DE84C4C086971915A79CF7BCA2E5656690983A2FDB2A04` (`7,704` bytes — **EXACT MATCH**).
  - `dist/kernel/rate-limit.service.js.map`: disk SHA-256 === emitted SHA-256 = `F3C63BA066CBEE197AAFE649BAF5D313BA4053D0BB13F0C9F4B6936733412355` (`4,580` bytes — **EXACT MATCH**).
- **Explicit Human Approval:** Obtained prior to restoration and prior to removing the exposed `htdocs` backup.

### 3.3 Non-Destructive Git Recovery Execution (Zero History Rewrite)
Executed strictly without `reset --hard`, `commit --amend`, `rebase`, or `clean`:
1. Added temporary worktree on `main` (`git worktree add C:\Users\DigitalPoint\yamna-recovery\main-fix-worktree main`), leaving `feat/messaging-p0-foundation` and all 11 Phase 2A files untouched.
2. Copied verified `rate-limit.service.ts` into the `main` worktree and created forward baseline-fix commit **`49deb6d91e0156f9fae997b33f6f622d38fd6fb2`** (`49deb6d`, parent `117f17b` intact).
3. Removed temporary worktree (`git worktree remove`) and ran `git merge --ff-only main` on `feat/messaging-p0-foundation` — fast-forwarding cleanly to `49deb6d` while preserving **11/11** uncommitted Phase 2A files (`0` SHA-256 diffs) and creating **zero implementation commit**.

| Git Reference | Exact Value |
| :--- | :--- |
| **Git Version** | `git version 2.43.0.windows.1` |
| **Initial Snapshot Commit (Preserved)** | `117f17b5695f42d1ae33597f039943a2e15445a1` (`117f17b`) |
| **Compiling Baseline Commit (`main`)** | **`49deb6d91e0156f9fae997b33f6f622d38fd6fb2`** (`49deb6d`) |
| **Active Implementation Branch** | `feat/messaging-p0-foundation` (HEAD = `49deb6d`, zero implementation commits) |

---

## 4. Gate 0A Verdict

**`PASSED`** — Compiling Git baseline (`49deb6d`) established non-destructively, Apache-exposed backup eliminated and verified outside `htdocs`, and original persistent DB (`apps/api/.data/yamna-pg`) verified untouched (`0` SHA-256 diffs).
