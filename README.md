<p align="center"><img src="build/icon.png" alt="Skein" width="128"></p>

<h1 align="center">Skein</h1>

<p align="center">A desktop app for Claude Code, Codex, Antigravity and Pi threads, on local and remote machines.<br>Vim-first and fully keyboard-driven, with tmux-inspired workspaces.</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="Skein">
</picture>

## Run it

Needs Node 22+, pnpm 9+ and git.

```sh
git clone https://github.com/Subjective/skein
cd skein
pnpm install
pnpm start
```

`pnpm doctor` reports anything missing. To update: `git pull && pnpm install && pnpm start`.

## Develop

```sh
pnpm dev        # Electron with hot reload
pnpm dev:web    # the UI alone in a browser at http://localhost:5199, with sample data
pnpm test       # unit tests
pnpm typecheck
pnpm smoke      # node-pty and node:sqlite inside Electron
```
