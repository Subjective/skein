<p align="center"><img src="build/icon.png" alt="Skein" width="128"></p>

<h1 align="center">Skein</h1>

<p align="center">A desktop app for Claude Code, Codex and Antigravity threads, on local and remote machines.<br>Vim-first and fully keyboard-driven, with tmux-style panes and workspaces.</p>

![Skein](docs/screenshot.png)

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
