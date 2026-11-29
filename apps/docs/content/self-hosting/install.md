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

## Proxies in front of the server

The limits by IP need the address of the client, not that of your proxy. The setting `security.trustedProxyHops` says how many proxies sit in front of the server. The installer sets it on the first install, `1` with Caddy and `0` without, and again only when you switch Caddy on or off. When you change it in the dashboard, updates keep your value. A restore on a new server keeps the value of the backup. The server reads it on start, so restart it after a change:

```
sudo docker compose --project-directory /opt/marquekey -f /opt/marquekey/compose.yml -p marquekey restart server
```
