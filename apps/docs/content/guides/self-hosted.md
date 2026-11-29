---
title: Self-hosted
description: Run your own Marquekey server, where its documentation lives and how to keep it updated.
---

Marquekey is open source and runs on your own infrastructure. One command installs the server, the dashboard, the store and the portal.

## The documentation of your version

Every server serves these docs at `/docs`, so a self-hosted install always documents the version it runs. The public site at docs.marquekey.com follows the latest release.

## Operating it

- Back up the database and the encryption key. Secrets are write-only: the server does not start without them.
- Settings live in the database and are changed from the dashboard.
- Update by installing the new release; migrations run on start.
