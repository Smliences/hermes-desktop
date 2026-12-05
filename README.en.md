# Hermes Desktop Client

[中文](README.md) | **English**

> The official Hermes desktop client was too ugly, so I built this DeepSeek-style shell for it.

An Electron desktop client for the local `hermes` CLI (Nous Research Hermes Agent). Built with a **4-tier Apple Liquid Glass UI system** (Dark / Light themes) and macOS inset floating canvas for fluid streaming chat, floating Orb + HUD quick capture, and multi-task workflows.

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

- **macOS (x64)**: Download `Hermes.Desktop.Client-0.2.1.dmg` from [Releases v0.2.1](https://github.com/Smliences/hermes-desktop/releases/tag/v0.2.1).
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
| **Liquid Glass Workspace** | macOS inset floating canvas + 4-tier Liquid Glass hierarchy (L1 ambient / L1.5 frosted wells / L2 glass cards & controls / L3 blurred popovers), Dark / Light themes, borderless Hermes brand mark & centered landing watermark, unified neutral glass focus rings |
| **Streaming & Steering** | Block-incremental Markdown, collapsible thinking & tool steps, Liquid Glass composer with circular lens send/stop buttons, `⌘Enter` mid-turn steer, queue edit & reorder |
| **Navigation & Palette** | Unified floating glass active states across sidebar nav, project groups, sessions, and settings, `⌘K` grouped fuzzy palette, `⌥↑/↓` prompt nav, scroll memory |
| **Floating Orb & HUD** | `84×84` ceramic orb + standalone mini chat HUD, bidirectional window toggle, isolated context |
| **Hosted Rooms** | Rounded Liquid Glass rails & drawers, multi-member group chat rooms, JSON-RPC bridge, per-member Profile & model configuration |
| **Kanban & Preview** | Liquid Glass task cards & filter pills, Linear-style task detail modal, live file preview for Markdown / Web / PDF / Image / Sheet |
| **Profiles & Extensions** | Isolated `userData` profile switching, host-gateway reuse (no restart), stale-while-revalidate plugin/skill cache with detail view & live toggles |

---

## Shortcuts

| Shortcut | Action |
|---|---|
| `⌘⇧M` | Collapse main window to floating Orb (stays in Dock & `⌘+Tab`) |
| `⌥⇧H` (`Option + Shift + H`) | Global toggle for floating Orb HUD when main window is minimized |
| `⌥⇧J` (`Option + Shift + J`) | Expand from floating Orb HUD back to main window |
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
