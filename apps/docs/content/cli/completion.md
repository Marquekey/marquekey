---
title: Shell completion
description: Complete commands, flags and live values such as products, plans and licenses in bash, zsh, fish and PowerShell.
---

The CLI completes commands and flags. It also completes values that live in your account, such as products, plans, licenses and customers, by asking the server of your active profile.

## Install

```bash
marquekey completion install
```

The command detects your shell, shows the line it will add to your startup file and asks you to confirm. To choose the shell yourself:

```bash
marquekey completion install zsh
```

| Shell | File it changes | Line it adds |
|---|---|---|
| bash | `~/.bashrc` | `source <(marquekey completion bash)` |
| zsh | `~/.zshrc` | `source <(marquekey completion zsh)` |
| fish | `~/.config/fish/completions/marquekey.fish` | `marquekey completion fish \| source` |
| PowerShell | your PowerShell profile | `marquekey completion powershell \| Out-String \| Invoke-Expression` |

The line goes between two marker comments, so running the command again replaces it and does not duplicate it. Open a new terminal to use it.

Bash also needs the `bash-completion` package. The command warns you when it is missing.

## Install by hand

Print the script and put it where you want:

```bash
marquekey completion bash
marquekey completion zsh
marquekey completion fish
marquekey completion powershell
```

## After sign in

After `marquekey auth login`, in an interactive terminal, the CLI offers to install the completion when it is not installed. In scripts and CI it never asks.
