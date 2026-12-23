---
name: tinka
description: Install or update Tinka in a project, and use a project's Tinka boards when TINKA.md or tinka/project.json is present. Trigger whenever the user asks to install, set up, restore or update Tinka, mentions Tinka or board comments, is brainstorming, planning, weighing a choice or thinking something through in a project that has Tinka, or wants explorations, alternatives to compare, designs, mockups, prototypes, diagrams or review rounds shown on a project's Tinka boards.
---

# Tinka

Tinka is never version-pinned. It checks once a day for new releases, surfaces available updates in the UI, and updates straight to the latest release when asked while swapping the running backend cleanly on the same port.

## Using Tinka in a project (`TINKA.md` or `tinka/project.json`)

Read the project's `AGENTS.md` and `TINKA.md` first, then the installed app's `tinka/app/docs/QUICKREF.md` (on an install without it, `tinka/app/docs/AGENT.md`). Open `AGENT.md` or `PROTOCOL.md` only for the tasks the quick reference's last section names, and a board's `AGENTS.md` only if one exists.

In a project with Tinka, boards are the expected place for explorations, alternatives to compare, designs, mockups, prototypes, diagrams, review rounds, and visual work worth finding again: put the work on a board and give the user its direct Tinka `link` whenever you mention it (not just Home or the board; `cli.mjs link FILE_OR_TITLE` finds it again), in addition to showing it the usual way in the conversation. Board links open only on this computer (`127.0.0.1`), so when the user may be away (such as on a phone) or wants to see it immediately, also send a picture with the link (`item shot` or `board overview`; see `docs/AGENT.md`). Tinka assists your workflow and never overrides what the user asks for.

### Tinkas vs. Tinka tools

- **Tinkas (`item.create`):** Real work pieces to show, compare, version, or review (images, HTML mockups/prototypes, PDFs, videos, long-form Markdown docs, URLs).
- **Tinka tools (directly on the board):**
  - *Everyday canvas tools:* `text.create` (auto-height Markdown headings, intros, bullets, clickable `[ ]` checklists — omit `height`), `sticky.create` (colored callouts, questions, `"Still building…"` status notes), `arrow.create` (curved/elbow/straight connectors with optional labels — bounding box computed automatically), `sticker.create` (emoji badges/reactions).
  - *Organization & diagram tools:* `region.create` (tinted background zones with headers), `container.create` (auto-layout vertical/horizontal/grid stacks), `shape.create` (flowchart shapes: `rounded`, `diamond`, `ellipse`, `rectangle`).
- **Never wrap a board intro, caption, checklist, or status note inside a Tinka card** — put it directly on the board with `text.create` or `sticky.create`.

Whenever opening or returning to boards, run `node tinka/app/cli.mjs start --config tinka/local/config.json` even if a saved URL answers, and always give the person the actual URL it prints. `start` checks that address itself; only if it does not say so, verify `/api/health` matches this project's canonical config path, boards root, and project label. When `tinka/app/` and `tinka/project.json` are already present without `tinka/local/` (such as a project copied from a pre-installed template), `start`—as well as `inbox`, `tools call`, and `update`—creates `tinka/local/config.json` and `<boards>` automatically on first run with no `setup.mjs` step.

When the user mentions comments, notes, or feedback on the boards, run `node tinka/app/cli.mjs inbox --config tinka/local/config.json`.

## Updating Tinka (including projects still on `<= 1.11`)

Never treat `tinka/project.json`, `tinka/setup.mjs`, or `TINKA.md` as a version pin, and never answer an update request by keeping an older installed version.

- **Standard CLI / agent update:** Run `node tinka/app/cli.mjs update --config tinka/local/config.json now` (on `1.12+`, bare `update` also installs latest). Including `now` upgrades `<= 1.11` projects straight to the latest release in one step even if the project still has a legacy `tinka/setup.mjs` or a `"version"` field in `tinka/project.json`. The update swaps the running backend cleanly on the same port and automatically refreshes `tinka/setup.mjs`, `AGENTS.md` markers, and the Tinka-managed section of `TINKA.md` while stripping any legacy `version` key from `tinka/project.json`.
- **Pre-installed templates vs. installing or restoring when there is no `tinka/app`:** When `tinka/app/` and `tinka/project.json` are already present without `tinka/local/` (for example, a new project created from a pre-installed template), `node tinka/app/cli.mjs start --config tinka/local/config.json` initializes `tinka/local/config.json` and `<boards>` automatically on first run without running `tinka/setup.mjs`. Because `tinka/app/` and `tinka/local/` are git-ignored, a fresh Git clone (or a project whose template did not include `tinka/app/`) has `tinka/setup.mjs` and `tinka/project.json` without `tinka/app/`. That is normal: Tinka is not installed on this machine yet, and nothing was lost. On a new project with empty boards, tell the user you are installing Tinka; do not call it missing. Say restoring only when the project clearly used Tinka before: its boards already hold work (after cloning to another machine, say), or its app folder was removed. On a `1.12+` checkout, run `node tinka/setup.mjs` to install the latest online release and create `tinka/local/config.json`. If an older checkout's `tinka/setup.mjs` predates `1.12` (or if no `setup.mjs` exists), download `tinka-install.mjs` from `https://github.com/bladnman/tinka/releases/latest` and run `node /absolute/tinka-install.mjs --project /absolute/project`.

Existing installations may use `.tinka/app`, a custom `--config` path, or legacy `{projectRoot, appPath, configPath}` entries in `~/.config/tinka/workspaces.json`; match this project explicitly.

## Installing Tinka in a new project

Download `tinka-install.mjs` from `https://github.com/bladnman/tinka/releases/latest` (see `https://tinka.metal-sole.com/install.md`), then run:

```sh
node /absolute/tinka-install.mjs --project /absolute/project
node /absolute/project/tinka/app/cli.mjs start --config /absolute/project/tinka/local/config.json
```

Preserve existing boards, earlier rounds, stable IDs, and notes, and keep all project files outside the replaceable `tinka/app` directory.
