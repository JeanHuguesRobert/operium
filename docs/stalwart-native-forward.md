# Native Stalwart backup forwarding

The native Stalwart SQLite backup is the durable source queue. A published
manifest marks a complete snapshot. The existing SSH handoff locality is the
receiver. No extra daemon, database, credential or secret export is needed.

The forwarder transfers intact native manifest and encoded chunks. It indexes
exact bytes by SHA-256, preserves native relative paths in a reference, retries
missing objects after disconnection, and acknowledges only after checking the
published objects and reference. Native restore checks the original BLAKE3
integrity; the forwarding receipt proves byte preservation, not a new
application-level restore. Source backups are not deleted by this tool.
Existing qualified native references with matching files are reused.

The source is protected by the mail service's existing Unix permissions.
Install the forwarder as an owner-controlled executable; it uses the ordinary
existing SSH transport user for network operations. It never loads an admin
password or starts a mail server.

For a new deployment, create the private receiver handoff directory with
objects, refs and inbox subdirectories before using the forwarder. Keep its
existing access policy. Run the synthetic test:

    python3 scripts/ops/stalwart-native-forward.py --self-test

Example invocation (adapt the transport user and SSH alias to the node):

    sudo /usr/local/sbin/stalwart-native-forward \
      --source /var/backups/stalwart-native \
      --ssh-target recovery-node --transport-user operator \
      --destination snapshots/source-stalwart

The destination is relative to the receiver's operium-handoffs directory.
This implementation currently supports a Windows SSH receiver and SQLite
native manifests version 1. Its Node runtime must be available over SSH.

Schedule with the existing systemd timer mechanism, e.g. every 15 minutes.
One oneshot unit per source prevents overlapping runs. A disconnected
receiver is a failed attempt, not a lost backup. Do not start a parallel
legacy capture job. A full disk remains a separate operational condition;
retention and pruning require an explicit policy and acknowledged objects.
