---
title: Environment variables
description: The environment variables the marquekey CLI reads, from credentials for CI to the folders it uses for its files.
---

## Credentials and profile

| Variable | What it does |
|---|---|
| `MARQUEKEY_URL` | The server to talk to. Without a token it picks the saved profile for that server. |
| `MARQUEKEY_TOKEN` | An API key to use instead of a saved profile. It needs `MARQUEKEY_URL`: the CLI never sends a token to a server you did not name. |
| `MARQUEKEY_PROFILE` | The saved profile to use. |
| `MARQUEKEY_TLS_FINGERPRINT` | The SHA-256 fingerprint of the public key of the server certificate (`sha256//...`), trusted instead of the one saved in the profile, at login and on every connection. Use it for a server with a certificate your computer does not trust. |

The order is: the `--profile` flag, `MARQUEKEY_PROFILE`, `MARQUEKEY_TOKEN` with `MARQUEKEY_URL`, `MARQUEKEY_URL` alone, the profile linked to the folder and finally the active profile. See [Scripting and CI](/cli/scripting-and-ci).

## Output

| Variable | What it does |
|---|---|
| `NO_COLOR` | Any value turns colors off. |

## Files and folders

| Variable | What it does |
|---|---|
| `XDG_CONFIG_HOME` | Folder for the configuration. Default: `~/.config`. The CLI uses `marquekey/` inside it. |
| `XDG_CACHE_HOME` | Folder for the cache. Default: `~/.cache`. |
| `APPDATA`, `LOCALAPPDATA` | On Windows, the folders for the configuration and for the cache. Both must be set. |
| `HOME` | Where the CLI looks when the folders above are not set. |
| `SHELL` | Used by `marquekey completion install` to detect your shell. |

Product and mode are not environment variables. Use `--product` and `--mode`, or the context of the repository in `.marquekey/context.json`, which `marquekey init` writes (see [CLI getting started](/cli/getting-started)).
