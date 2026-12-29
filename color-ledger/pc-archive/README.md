# Windows summary archive

This optional Python utility stores rolling usage summaries in SQLite and generates CSV and HTML views. Each device has a latest-report view because consecutive reporting periods overlap. The archive does not contain the formulas and client records required for a full restore.

## Test in isolation

Use Python 3.11 or newer in this directory.

```powershell
py -3 -m unittest discover -s .
```

The tests use temporary databases and simulated responses. They cover deduplication, invalid payloads, pagination, retry checkpoints, exports and backup integrity.

## Operating notes

The default location is the Windows Documents folder under `Color Ledger/Archive`. The utility uses Windows DPAPI to protect credentials for the current user. Keep the entire archive outside the source repository.

- The original worker client reads `COLOR_LEDGER_SITE`. Set it to your HTTPS origin without a path. The `configure` command accepts a JSON object with a `token` field through a hidden prompt. Provision the matching digest as `ARCHIVE_SERVICE_TOKEN_SHA256` on the server.
- The [Pages client](../../cloudflare-pages/scripts/pc-cloudflare-sync.py) reads `COLOR_LEDGER_PAGES_SITE`. Its `prepare` command creates a separate local credential and reports the digest used by the worker.
- Verify the intended host before using `sync`. An archive credential belongs to one origin.
- The optional Windows installer copies the original worker client, registers a scheduled task and creates shortcuts. Review the installer first and ensure the scheduled process receives the correct environment variable. The installer does not run during a web build or test.
