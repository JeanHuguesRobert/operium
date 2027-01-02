---
title: Operium shared store on Fracta
description: Private SFTP exchange space for handoffs and reconstructible working-state artifacts.
document_role: operational
document_kind: runbook
visibility: private
lifecycle_state: active
update_policy: UP-DEFAULT-REVIEWED
license: CC BY-SA 4.0
affiliation: Institut Mariani / C.O.R.S.I.C.A., 1 cours Paoli, F-20250 Corte, Corsica
language: en
date: '2026-09-15'
status: working-paper
review:
  status: unreviewed
  reviewed_by: []
provenance:
  origin_type: unknown
  origin_repository: unknown
  origin_ref: unknown
  origin_date: unknown
  derived_from: []
---


# Operium shared store on Fracta

## Observed state

Bootstrapped and verified on 2026-07-28:

- `/srv/operium-store` and its six first-level directories are mode `0700`,
  owned by `ubuntu:ubuntu`;
- 26 GiB were available on the underlying filesystem at observation time;
- an SCP/SFTP upload-download round trip produced the same SHA-256 locally,
  remotely and after download;
- the disposable verification artifact was removed after the check;
- WinFsp 2.1.25156 and rclone 1.74.4 are installed on the Windows workstation;
- rclone remote `fracta-store` delegates authentication to `ssh fracta`;
- `H:` was mounted successfully in network mode and exposed all six spaces.
- scheduled task `Operium-Fracta-Store` remounts `H:` at interactive logon;
- the task was started manually once and returned a fresh working mount.

The persistent mount log is
`C:\Users\admin\AppData\Local\Operium\logs\rclone-fracta-store.log`.

On `poco-jhr`, rclone 1.74.4 is installed in native Termux. Its
`fracta-store` remote also delegates to `ssh fracta`; the local offline root is
`~/operium-handoffs`. An upload-download round trip was verified by three
matching SHA-256 hashes.

On `rpi3-view`, Raspberry Pi OS rclone 1.60.1 is configured as a lightweight
read-only consumer. It uses the existing local SSH key and Fracta's Tailscale
address. There is no repository checkout, mount, timer, service or persistent
rclone process. The local cache is `~/.cache/operium/shared-store`; its initial
8 KiB contains only the 24-byte `FORMAT` marker, verified against Fracta by
SHA-256.

## Purpose

Fracta is currently the only permanently reachable Fractanet coding node.
It hosts a private exchange store at:

```text
fracta:/srv/operium-store
```

The store is a rendezvous point, not a unique authority and not a live shared
worktree. PC and Termux keep their active Git worktrees and SQLite working
databases locally.

Transport deliberately reuses SSH/SFTP. Windows may present the store as a
network drive through rclone and WinFsp. Termux should initially use explicit
`rclone copy` and `rclone check` operations so that work remains available
while disconnected.

## Layout

| Path | Role |
|---|---|
| `inbox/` | Upload staging; publish by atomic remote rename |
| `objects/` | Immutable content-addressed artifacts |
| `handoffs/` | Versioned `operium.handoff.v1` manifests |
| `refs/` | Small pointers to current generations |
| `snapshots/` | Closed, verified snapshots such as SQLite caches |
| `archive/` | Superseded manifests retained for provenance |
| `FORMAT` | Store format marker (`operium.shared-store.v1`) |

The root and first-level directories are owned by `ubuntu:ubuntu` with mode
`0700`. Access currently follows the existing SSH identity used by
`ssh fracta`; no additional public service or password database is introduced.

`/srv/sync` is a separate Syncthing-managed directory and must not be reused
for this store.

## New-download synchronization (Semantic Backup, phase 1)

The [owning packet, #21](https://github.com/JeanHuguesRobert/operium/issues/21)
separates the live hot/warm shared surface from the immutable shared store
above. On 2027-01-02 a direct two-node Windows / hosted Linux topology was
qualified without the original Fracta rendezvous node. Reuse Syncthing and the
existing Tailscale mesh; do not introduce another synchronization service.

### Confederation through selective sharing

Principal observation, 2027-01-02: independently scoped Syncthing folders are
compatible with the existing [Confederation of Fractanets](https://github.com/JeanHuguesRobert/cogentia/blob/main/research/ia_pour_tous_ia_pour_chacun.md#6-des-jumeaux-personnels-et-collectifs-à-la-confédération)
and its Principle of Locality. Each future sharing space can materialize a
bilateral or multilateral agreement between autonomous parties: explicit
participants, selected data, direction of replication and terms of withdrawal.
Membership in one space implies neither membership in another nor extension
of a mandate. Cogentia/COP governs the agreement; Operium integrates it;
Syncthing implements device-level replication. Device identity is not party
authority, and withdrawal stops future synchronization, not possession of
copies already received. This is a convergence hypothesis grounded in the
qualified two-node personal sharing case, not an implemented inter-Fractanet
agreement protocol. Reuse existing primitives when a real cooperation need
arises; no new service or global shared namespace is required by this note.

### Provisioning and scope

1. Resolve the effective Windows Downloads known folder, not an assumed
   `%USERPROFILE%\Downloads`. For a hosted Linux browser, resolve its actual
   download directory and service account. Create a new, empty child directory
   (the deployment uses `Partagés`) on each machine. Do not move, import, or
   synchronize the pre-existing download trees. A new folder ID is distinct
   from any historical Syncthing folder.
2. Reuse the existing Windows Syncthing device identity and configuration.
   Install the corresponding upstream release on the Linux node; verify the
   release asset digest before installation. The tested release was 2.2.0 on
   Windows amd64 and Linux arm64. The Linux user installation uses
   `~/.local/bin/syncthing`, an explicit private home at
   `~/.local/state/syncthing`, and one `syncthing.service` user unit.
3. Pair only the two intended device identities using explicit Tailscale TCP
   addresses. On Linux, bind synchronization to its mesh address on port
   22000 and its management API to loopback; disable discovery, relays and NAT
   traversal. Use one new send/receive folder with identical ID on each side,
   ignore cross-platform permissions, and make the Linux folder writable by
   both the sync service and the hosted browser account (dedicated group,
   setgid directory). Keep configuration keys and device identities private.
4. Install matching local `.stignore` files before enabling the folder:

   ```text
   *.crdownload
   *.part
   *.partial
   *.tmp
   .org.chromium.Chromium.*
   .com.google.Chrome.*
   ```

   The tested Linux configuration uses a 2 GB minimum free-space threshold
   for incoming Syncthing writes. This is not a storage quota or a limit on
   native browser downloads. Monitor actual disk capacity. Completed files
   with excluded suffixes are intentionally not synchronized.
5. **Principal decision, 2027-01-02: selective sharing.** Keep the existing
   default download locations unchanged. The new child directory `Partagés`
   is a deliberate sharing surface: move or copy only selected files into it
   on either node, then let Syncthing replicate them automatically. A file
   saved directly into that child directory is also shared. Ordinary downloads
   remain local; no automatic ingestion of the parent directory and no
   change to browser preferences or historical Syncthing configuration.

### Startup and status

On Windows, reuse the existing enabled Syncthing logon task. With the Linux
user service running under its owning account:

```bash
systemctl --user is-enabled syncthing.service
systemctl --user is-active syncthing.service
systemctl --user status syncthing.service --no-pager
loginctl show-user "$USER" -p Linger
~/.local/bin/syncthing cli --home="$HOME/.local/state/syncthing" show connections
```

For unattended Linux startup, the owner or an independently authorized
privileged executor enables lingering for that service user using
`sudo loginctl enable-linger <service-user>`. Verify `Linger=yes`, then verify
service activity and peer reconnection following the next authorized host
boot. Do not add a competing daemon or reboot a shared node merely for this
check. If lingering is not yet enabled, report the startup dependency.

On Windows, run `syncthing cli show connections` with the installed executable
and check the existing scheduled task. Use the actual installed path if it is
not on PATH. The CLI uses the local configuration and does not require exposing
API credentials or disabling TLS validation.

### Reality Test and recovery

Use distinct small synthetic text files, one from each side. Compare actual
SHA-256 bytes on both sides (`Get-FileHash -Algorithm SHA256` on Windows,
`sha256sum` on Linux), verify the peer is connected directly over TCP, and
check folder status is idle with no needed files or pull errors. Then download
synthetic files through both actual browsers, verify they land in the original
parent directories, and explicitly move the two witnesses into their local
shared child directories. Verify both hashes on both nodes. Test offline
catch-up and name conflicts before claiming qualification of those behaviors. Restart the single service to
verify reconnection without changing device identity. A restart is not a
host-boot test.

Observed on 2027-01-02: both synthetic files (126 bytes total) arrived with
matching SHA-256, folder status idle, zero needed files and zero errors;
Linux service restart reconnected successfully; Windows logon task was
already enabled. A subsequent offline catch-up test stopped the Linux service,
created a distinct file on Windows, verified it was absent on Linux, then
started the service and verified the received SHA-256 matched. Historical
folder configuration compared unchanged. The
[verified CPS checkpoint](https://github.com/JeanHuguesRobert/operium/issues/21#issuecomment-8317089683)
records the initial evidence. Subsequent owner intervention was verified:
`Linger=yes`, user unit enabled and active. Host boot remains to be observed
on the next authorized restart. Both actual native browser downloads landed
in their historical parent directories. The Principal explicitly chose to
retain this behavior. The two synthetic browser downloads were then moved
into the respective `Partagés` directories and both SHA-256 hashes matched
on both nodes. Final folder status idle, 5/5 files, zero needed files, zero
errors. The selective-sharing workflow is qualified; no browser preference
change is required.

This shared folder is **not a backup**. Deletions and edits can propagate and
concurrent writes can produce conflict copies. Resolve conflicts explicitly;
never treat peer replication as a sufficient verified archive. To stop sharing,
pause the new folder on both sides and disable its dedicated Linux service if
unused. Browser download locations need no restoration. Preserve the
files and the historical folder; removal of data is a separate operation.

## Bootstrap and status

From an Operium checkout:

```bash
node scripts/ops/fracta-shared-store.js status
node scripts/ops/fracta-shared-store.js apply
node scripts/ops/fracta-shared-store.js status
```

`apply` is idempotent. It creates directories and normalizes their ownership
and modes; it does not remove stored objects.

## Windows access

Configure an rclone SFTP remote using the existing SSH key and the Tailscale or
SSH alias for Fracta. Do not put a private key or password in the repository.

After `rclone config`, verify before mounting:

```powershell
rclone lsd fracta-store:/srv/operium-store
rclone mount fracta-store:/srv/operium-store H: --network-mode --vfs-cache-mode writes --volname Operium-Handoff
```

The remote root should be `/srv/operium-store`. Run the mount as the normal
desktop user so that Explorer and non-elevated development tools see the same
drive.

## Termux access

Prefer an offline-capable local working directory:

```bash
rclone copy fracta-store:handoffs ~/operium-handoffs/handoffs
rclone copy ~/operium-handoffs/outbox fracta-store:inbox
rclone check ~/operium-handoffs/outbox fracta-store:inbox
```

Operium will later wrap these operations as `handoff pull`, `push` and
`resume`.

Until then, the portable Node wrapper provides the transfer operations on both
Windows and Termux:

```bash
node scripts/ops/fracta-shared-store-client.js status
node scripts/ops/fracta-shared-store-client.js pull
node scripts/ops/fracta-shared-store-client.js push
node scripts/ops/fracta-shared-store-client.js check-outbox
```

`push` intentionally lands files in `inbox/`; it does not claim that they are
published handoff objects.

## Raspberry Pi edge access

The Pi is not a development node. Its desired profile is
`profiles/tools.rpi3-view.v1.yaml`.

Only explicitly addressed projections are copied:

```bash
rclone copyto \
  fracta-store:/srv/operium-store/FORMAT \
  ~/.cache/operium/shared-store/FORMAT

# Future kiosk projection, when present:
rclone copy \
  fracta-store:/srv/operium-store/snapshots/rpi3-view \
  ~/.cache/operium/shared-store/views
```

The cache target is bounded by policy to 500 MiB. `objects/` and `handoffs/`
are excluded from the Pi profile. A timer should be added only after a real
kiosk refresh cadence exists; until then refresh is explicit and leaves no
resident process.

## Publication invariant

1. Write an object to `inbox/` under a unique temporary name.
2. Compute and compare its SHA-256 on both ends.
3. Rename it atomically into `objects/<sha256>`.
4. Publish the manifest only after every referenced object is present.
5. Update a ref last.

Interrupted uploads therefore remain distinguishable from published objects.

## Boundaries

- Never open the same live SQLite database from several nodes through the
  mounted store. Exchange immutable event batches or closed snapshots.
- Never develop inside a Git worktree located on the mount. Exchange commits,
  bundles, patches and handoff manifests.
- Never publish secret values. A handoff may reference the authority path and
  record presence or a safe fingerprint.
- `/srv/views` remains the public projection store. Private handoff artifacts
  stay under `/srv/operium-store`; redacted views may be derived later.
- The future blackboard, causal graph, temperature-based views, symbolic rules
  and ReactiveSets are exploratory projections over traces. They are not
  requirements of this first SFTP store.

## Verification

```bash
ssh fracta "stat -c '%a %U:%G %n' /srv/operium-store"
sftp fracta
sftp> ls /srv/operium-store
```

A complete round trip must upload a disposable file into `inbox`, compare its
SHA-256 locally and remotely, download it, compare again, then remove only that
test artifact.
