---
title: High availability
description: Run several Marquekey nodes against a Postgres with failover, add and remove nodes, and recover after a failure.
---

High availability needs an Enterprise license with `instance.ha`. Several nodes on one database work in every edition; the license adds the node panel, the check and `marquekey-admin ha join`. If the license ends, running nodes keep running.

## What you need

- A Postgres with failover, managed or with Patroni. The bundled Postgres of the installer does not fail over.
- Two or more servers for the nodes, in front of a load balancer or DNS with a health check on `GET /readyz`.
- A remote backup destination: a node keeps its local backups on its own disk.

## The database URLs

A node uses two URLs, as in [Install](/self-hosting/install#the-database-urls): `DATABASE_URL` with a login that does not own the tables, and `DATABASE_MIGRATION_URL` with the owner. Name every Postgres host in both, with the session target and a short connection timeout:

```
DATABASE_URL=postgres://marquekey_app:APP_PASSWORD@db-a:5432,db-b:5432/marquekey?target_session_attrs=read-write&connect_timeout=5
DATABASE_MIGRATION_URL=postgres://marquekey:OWNER_PASSWORD@db-a:5432,db-b:5432/marquekey?target_session_attrs=read-write&connect_timeout=5
```

A node connects only to the host that accepts writes. During a failover:

- Transactions in progress fail and the API answers `503` with `Retry-After`. The SDKs retry and the licensed apps keep their documents.
- While no host accepts writes, requests also answer `503`.
- When a host is promoted, the connection pool, the jobs and the heartbeats move to it without a restart.

If your provider gives a single endpoint that follows the primary, use that host alone.

### TLS to the database

Connect the nodes to an external Postgres with TLS. With PostgreSQL 18 or later, set the key exchange groups on the database so that it prefers the hybrid post-quantum group and still accepts the others:

```
ssl_groups = 'X25519MLKEM768:X25519:prime256v1'
```

The bundled Postgres of the installer talks to the server over the private network of Docker, without TLS, and is not part of this.

## Point the first node to the database

The installer starts its own Postgres unless `/opt/marquekey/.env` already names another one, and `ha join` refuses a node whose database is that bundled Postgres. Put the first node on the Postgres with failover in one of two ways:

- **A new instance:** before you install, write `/opt/marquekey/.env` with mode `600` and the two URLs of [The database URLs](#the-database-urls). Then run `sudo sh marquekey.install.sh --domain licenses.marquekey.com --no-caddy` on that server, with the host name of the load balancer. The installer keeps both URLs, writes the other secrets and starts no Postgres.
- **An instance that already runs on the bundled Postgres:** take a backup, then restore it on the first node with `--database-url`, as in [Restore into a new primary](#restore-into-a-new-primary).

## Behind the load balancer

Set `security.trustedProxyHops` in the settings of the instance to the number of proxies in front of each node: `1` for the load balancer alone, `2` for the load balancer and Caddy on the node. With `0`, every request seems to come from the load balancer and all clients share the limits by IP. The server reads it on start, so restart the nodes one by one after the change. Updates keep the value you set; the installer changes it only when you switch Caddy on or off. The setting is the same for every node, so put the same chain of proxies in front of all of them.

A node with `--no-caddy` listens on port `4100` on every interface. Open that port only to the load balancer: with the setting above `0`, a client that reaches the node directly could send its own `X-Forwarded-For`.

## Add a node

1. Copy `/opt/marquekey/.env` from a running node to the new server, with your own tools. Marquekey never sends secrets over the network.
2. Run the installer of the same version on the new server:

```
sudo sh marquekey.install.sh admin ha join --env-file /path/to/copied.env --no-caddy
```

The command checks the license, that the database accepts writes and that `MARQUEKEY_KEK` opens the data of the instance. If a check fails, nothing is started and nothing stays on the server. It accepts the options of the installer, such as `--domain` if the node ends TLS with Caddy.

3. Add the server to the load balancer.
4. Delete the copied file.

## Check the instance

- `GET /v1/instance-admin/nodes` lists the nodes. A node sends a heartbeat every 15 seconds and is marked stale after `ha.nodeStaleSeconds`.
- `GET /v1/instance-admin/ha/check` verifies that at least two `api` nodes and one `worker` node are live, that the database accepts writes and that the backups are up to date.

Both are for the operator of the instance.

## Remove a node

1. Take the server out of the load balancer.
2. Stop it with `sudo docker compose -p marquekey down`.

The node turns stale and leaves the list after `ha.nodeForgetSeconds`.

## Fail over the database

1. Promote the replica with your provider or with Patroni, if it does not happen on its own.
2. Confirm that `GET /readyz` answers `200` on every node and that `GET /v1/instance-admin/ha/check` reports a writable database.
3. Check that the old primary cannot accept writes before you bring it back, and return it as a replica.

If the new primary has another host name, update `DATABASE_URL` and `DATABASE_MIGRATION_URL` in the `.env` of every node and restart them one by one.

## Recover

- **A node is down:** the load balancer stops sending it requests and the other nodes take its jobs. Restart it, or replace it with `ha join`.
- **No host accepts writes for a long time:** the API answers `503` and the licensed apps run on their grace period. See [Grace and server outages](/guides/grace-and-server-outages).
- **The data is lost:** see [Restore into a new primary](#restore-into-a-new-primary).

## Restore into a new primary

A backup keeps the `.env` of the instance, with the database URLs it had when it was taken. To restore into a primary with other host names, pass the new URL:

1. Stop every node with `sudo docker compose -p marquekey down`.
2. On one node, restore the latest backup with the recovery key you saved in the setup:

```
sudo marquekey-admin restore /path/to/marquekey-backup.tar --recovery-key /path/to/recovery-key.txt --replace --database-url 'postgres://marquekey:PASSWORD@db-c:5432,db-d:5432/marquekey?target_session_attrs=read-write&connect_timeout=5'
```

`--replace` is needed because the node already holds an instance. `--database-url` replaces the database URLs of the backup before the database is restored; without it the restore writes to the hosts of the backup. Give it the owner of the tables, because the restore rebuilds them. If the restore stops halfway, run the same command again, with the same `--database-url`.

After the restore the node runs with that single URL, as the owner. To go back to two URLs, edit `/opt/marquekey/.env` on the node: move that URL to `DATABASE_MIGRATION_URL`, set `DATABASE_URL` with the login that does not own the tables, and restart it with `sudo docker compose --project-directory /opt/marquekey -f /opt/marquekey/compose.yml -p marquekey up -d --force-recreate server`.

3. Copy `/opt/marquekey/.env` of the restored node to every other node, with your own tools, and start each one with `sudo docker compose --project-directory /opt/marquekey -f /opt/marquekey/compose.yml -p marquekey up -d`.
4. Signing stays paused until an operator confirms the review of the chain of trust in the dashboard.

## Keep the versions together

Update one node at a time. Migrations run when the first node starts, so run the same version on every node as soon as you can. `ha join` warns when other nodes run another version.
