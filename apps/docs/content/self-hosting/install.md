---
title: Install
description: Install Marquekey on your own server, with the bundled Postgres or with a database of yours, and what the installer writes.
---

One command installs the server, the dashboard, the store and the portal on a Linux server with Docker Engine 24 or later:

```
sudo sh marquekey.install.sh --domain licenses.marquekey.com
```

With `--domain`, Caddy ends TLS in front of the server. Pass `--no-caddy` when your own proxy or load balancer ends TLS. Everything lives in `/opt/marquekey`, and `marquekey-admin` runs the later commands, such as `update`, `restore` and `kek rotate`.

## The database URLs

The installer writes two database URLs in `/opt/marquekey/.env`:

- `DATABASE_URL`, with the login `marquekey_app`. The server serves the API and runs the jobs with it. It does not own the tables, so it cannot change their structure or delete the history of events.
- `DATABASE_MIGRATION_URL`, with the owner of the tables, `marquekey`. It runs the migrations, prepares the login of `DATABASE_URL` on start and runs the deletions the retention of events allows.

With the bundled Postgres you do not have to do anything: the installer creates both and keeps them on every update and restore. An instance installed before with a single `DATABASE_URL` moves to the two URLs on its next update.

## Use your own database

For a managed Postgres, or a Postgres with failover for [high availability](/self-hosting/ha), write `/opt/marquekey/.env` before you install, with mode `600` and the two URLs:

```
DATABASE_URL=postgres://marquekey_app:APP_PASSWORD@db.internal.marquekey.com:5432/marquekey
DATABASE_MIGRATION_URL=postgres://marquekey:OWNER_PASSWORD@db.internal.marquekey.com:5432/marquekey
```

Then run the installer. It keeps both URLs, writes the other secrets and does not start a Postgres of its own.

- Give `DATABASE_URL` a login that does not own the tables, and put the owner in `DATABASE_MIGRATION_URL`.
- On start, the owner creates the login of `DATABASE_URL` if it is missing, with the roles `marquekey_api` and `marquekey_worker`, and gives it its password and those roles. The owner needs `CREATEROLE` for that; give it that attribute before the first start.
- With a single `DATABASE_URL` and the owner in it, the server runs as the owner of the tables. It works, but it is a configuration that is not hardened.

## Backups and the recovery key

The first time you set up backups, the dashboard creates the recovery key in your browser and shows it once. The key is one line that starts with `AGE-SECRET-KEY-PQ-1`; save it outside the server. The server keeps only its public part, which starts with `age1pq1`, and encrypts every backup to it. The key is a hybrid post-quantum age key, so a backup that someone copies today cannot be opened later with a quantum computer. A key that starts with `AGE-SECRET-KEY-1` is rejected with `wrong_recovery_key`: create a new one in the dashboard.

A backup is a `.tar` file with `manifest.json`, `postgres.dump.age` and `secrets.age`. To restore it, run `marquekey-admin restore` with the file and the key, as in [High availability](/self-hosting/ha#restore-into-a-new-primary). The restore works without the dashboard. To open the files by hand, use age 1.3 or later, the first release that reads post-quantum keys:

```
tar -xf marquekey-backup.tar
age --decrypt -i recovery-key.txt postgres.dump.age > postgres.dump
age --decrypt -i recovery-key.txt secrets.age > secrets.env
```

## Proxies in front of the server

The limits by IP need the address of the client, not that of your proxy. The setting `security.trustedProxyHops` says how many proxies sit in front of the server. The installer sets it on the first install, `1` with Caddy and `0` without, and again only when you switch Caddy on or off. When you change it in the dashboard, updates keep your value. A restore on a new server keeps the value of the backup. The server reads it on start, so restart it after a change:

```
sudo docker compose --project-directory /opt/marquekey -f /opt/marquekey/compose.yml -p marquekey restart server
```

The calls an app makes to the server after it is activated carry a signature in a header. The hybrid signature is 4498 characters, and the six signed headers together are about 4.9 KB. That fits the default limits of Caddy, Node (16 KiB for all the headers) and nginx. nginx reads a request line or a header into a buffer of 8 KiB (`large_client_header_buffers 4 8k`), so one header of 4.9 KB fits, but a proxy that lowers that buffer below 8 KiB makes the calls fail with `400` or `431`. Keep at least 8 KiB per header.
