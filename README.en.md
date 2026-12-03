# Hermes Desktop Client

[中文](README.md) | **English**

> The official Hermes desktop client was too ugly, so I built this DeepSeek-style shell for it.

An Electron desktop client for the local `hermes` CLI (Nous Research Hermes Agent). Minimal Dark / Light themes, built for fluid streaming chat, floating Orb + HUD quick capture, and multi-task workflows.

<p align="center">
  <img src="docs/assets/preview-dark.png" alt="Dark Mode Chat" width="100%" />
</p>

<details>
<summary>Light Mode (Minimalist New Chat)</summary>
<p align="center">
  <img src="docs/assets/preview-light-landing.png" alt="Light Mode Landing" width="100%" />
</p>
</details>

### Floating Orb & HUD States

| Ready (Breathing) | Busy (Spinning) | Approval (Badge) | Offline (Dot) |
| :---: | :---: | :---: | :---: |
| <img src="docs/assets/orb-idle.png" width="72" alt="Orb Idle" /> | <img src="docs/assets/orb-busy.png" width="72" alt="Orb Busy" /> | <img src="docs/assets/orb-approval.png" width="72" alt="Orb Approval" /> | <img src="docs/assets/orb-offline.png" width="72" alt="Orb Offline" /> |

<p align="center">
  <img src="docs/assets/preview-hud.png" alt="Hermes HUD" width="560" />
</p>

---

## Download & Install

- **macOS (x64)**: Download `Hermes.Desktop.Client-0.1.0.dmg` from [Releases v0.1.0](https://github.com/Smliences/hermes-desktop/releases/tag/v0.1.0).
- **Gatekeeper Note**: This is an unsigned local build. On first launch, go to **System Settings → Privacy & Security** and click **Open Anyway**.

### Prerequisite: `hermes` CLI

This app is a desktop shell around **Nous Research Hermes Agent** (`hermes` CLI). **The installer does not bundle the CLI or model runtime**, so `hermes` must be installed and configured locally first:

| Item | Details |
|---|---|
| **Required Binary** | Local `hermes` CLI (`hermes serve` WebSocket gateway; `hermes gateway ensure`, `plugins`, `skills`, `kanban`, `rooms` recommended) |
| **Config Reuse** | Reads `config.yaml`, `models.json`, and `state.db` directly from `~/.hermes/` (and `~/.hermes/profiles/<name>/`) |
| **Auto Probe Order** | `~/.local/bin/hermes` → `/usr/local/bin/hermes` → `/opt/homebrew/bin/hermes` → `~/bin/hermes` → `PATH` |
| **Fallback Mode** | Enters `mock-bridge.js` Demo mode automatically when `hermes` is not found (UI preview only) |

---

## Core Features

| Area | Capabilities |
|---|---|
| **DeepSeek-Style Workspace** | Minimal Dark / Light themes, fully collapsible sidebar (`0px`), unified typography, distraction-free landing |
| **Streaming & Steering** | Block-incremental Markdown, collapsible thinking & tool steps, `⌘Enter` mid-turn steer, queue edit & reorder |
| **Navigation & Palette** | `⌘K` grouped fuzzy palette (Pages / Sessions / Models / Profiles / Slash Commands), `⌥↑/↓` prompt nav, scroll memory |
| **Floating Orb & HUD** | `84×84` ceramic orb + standalone mini chat HUD, bidirectional window toggle, isolated context |
| **Hosted Rooms** | Multi-member group chat rooms, JSON-RPC bridge, per-member Profile & model configuration |
| **Kanban & Preview** | Linear-style task detail modal, live file preview for Markdown / Web / PDF / Image / Sheet |
| **Profiles & Cache** | Isolated `userData` profile switching, host-gateway reuse (no restart), stale-while-revalidate plugin/skill cache |

---

## Shortcuts

| Shortcut | Action |
|---|---|
| `⌥⇧H` (`Option + Shift + H`) | Global toggle for floating Orb HUD |
| `⌥⇧J` (`Option + Shift + J`) | Toggle between Main Window and Orb / HUD |
| `⌘ / Ctrl + K` | Open grouped Command Palette |
| `⌘ / Ctrl + B` | Toggle left sidebar |
| `⌘ / Ctrl + T` | New chat tab |
| `⌘ / Ctrl + F` | Find in chat / search sessions |
| `⌘ / Ctrl + 1 / 2` | Switch between Chat / Trace views |
| `Option + ↑ / ↓` | Jump between prompt turns |
| `⌘ / Ctrl + Enter` | Send message / steer running turn |
| `⌘ / Ctrl + /` | View all shortcuts |

---

## Development & Build

```sh
npm install
npm start          # Launch Electron desktop app
npm test           # Service unit tests + contract checks + package self-check
npm run test:ui    # Headless Chrome UI smoke tests
npm run dist:mac   # Build macOS .dmg (also dist:dir / dist:win / dist:linux)
```

<details>
<summary>Architecture & Test Suites</summary>

```text
Renderer (renderer/, vanilla JS)     ── Chat / Sidebar / Preview & Kanban / Groups / HUD
        ▲
        │ contextBridge allowlist (sandbox: true, contextIsolation: true)
        ▼
Main (main/main.js + main/services/) ── Pure Node services (unit-testable without Electron)
        ├── WS /api/ws       ──▶ hermes serve (reuses host-gateway, falls back to --isolated)
        ├── SQLite (read)    ──▶ ~/.hermes[/profiles/<name>]/state.db
        └── CLI / REST       ──▶ Plugins · Skills · Market · MCP · Kanban · Groups
```

| Command | Description |
|---|---|
| `npm run test:services` | Pure Node service regression tests (SQLite fixtures, mock gateway, Kanban REST, CLI parsing) |
| `npm run test:contracts` | Static contract checks for IPC / DOM / CSS / security boundaries / state machines |
| `npm run pack:check` | Packaging static check (icons, entrypoints, dependencies, `asar` config, asset references) |

</details>
