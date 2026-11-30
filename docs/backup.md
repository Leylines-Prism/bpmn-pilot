# Backing up the Docker version

[Version française](backup.fr.md)

BPMN Pilot does not back itself up. Everything the server keeps lives in one folder on the host,
which makes an encrypted backup simple with standard tools. This page covers the Docker version;
the online version keeps nothing on a server (see [online-privacy.md](online-privacy.md)).

## What to back up

| Item | Where | Notes |
|---|---|---|
| Data folder | `BPMN_DATA_DIR` (`./bpmn-data` next to the compose file by default) | `diagrams/` (My diagrams, with the hidden `.index.json` and the `.versions/` folder of named versions) and `exports/`. Hidden files must be included. |
| Settings | the `.env` file next to the compose file, and `mcp/.env` from the source code | Holds API keys and `MCP_TOKEN`: back it up **encrypted only**, or keep the secrets in a password manager instead. |
| Diagrams kept in the browser | the browser of each user | My diagrams saved "in this browser" never reach the server. Each user exports them (Export > .bpmn, or a project pack) or saves them on the server. |

The compose files and the images do not need a backup: they come from the repository and the registry.

## Consistency

The server replaces a saved diagram, a version or an index atomically (temporary file, then
rename): a copy taken while it runs never holds half of an update. A diagram being created at that
very moment may be caught half written. For a snapshot where the index and the files match exactly,
stop the server for the time of the copy:

```sh
docker compose -f docker-compose.image.yml stop mcp
# copy or back up the data folder
docker compose -f docker-compose.image.yml start mcp
```

## Encrypted backup with restic

[restic](https://restic.net) encrypts every backup (AES-256) with a password you keep, deduplicates,
and writes to a local disk, an SFTP server or object storage (S3 and compatible).

```sh
# Once: create the repository. Keep the password outside the backed up machine.
export RESTIC_REPOSITORY=/mnt/backup/bpmn-pilot      # or sftp:user@host:/path, s3:https://...
export RESTIC_PASSWORD_FILE=/root/.restic-bpmn-pilot  # file readable by root only
restic init

# Each backup (for example from a daily cron job or a systemd timer)
restic backup /opt/bpmn-pilot/bpmn-data --tag bpmn-pilot
restic forget --tag bpmn-pilot --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune

# Now and then: check that the repository is readable
restic check
```

Replace `/opt/bpmn-pilot/bpmn-data` with the absolute path of your `BPMN_DATA_DIR`.

## Restore

```sh
docker compose -f docker-compose.image.yml stop mcp
restic snapshots --tag bpmn-pilot                     # pick a snapshot
restic restore <snapshot-id> --target /tmp/restore
# put /tmp/restore/opt/bpmn-pilot/bpmn-data back in place of the data folder, then:
chown -R "${PUID:-1000}:${PGID:-1000}" /opt/bpmn-pilot/bpmn-data
docker compose -f docker-compose.image.yml start mcp
```

A backup counts only once a restore has worked: try one on another folder after setting it up.

## Without restic

Any tool that encrypts before the data leaves the machine fits. With [age](https://age-encryption.org):

```sh
tar -C /opt/bpmn-pilot -czf - bpmn-data | age -r <recipient-public-key> > bpmn-data-$(date +%F).tar.gz.age
# restore
age -d -i <key-file> bpmn-data-2026-01-31.tar.gz.age | tar -C /opt/bpmn-pilot -xzf -
```

## Storage quotas

`DIAGRAMS_MAX_COUNT`, `STORAGE_MAX_MB` and `EXPORTS_MAX_MB` cap what the server accepts (see the
README). They keep the data folder, and so the backups, within a known size. Past a quota the
server refuses the save with a message and never deletes anything.
