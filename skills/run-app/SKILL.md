---
name: run-app
description: "Run, stop, restart or check the status of an app locally on this machine, from the main repo or a dev's worktree. Use when the owner says to run the app, or after owner approval the coordinator asks for bug verification or a root-cause probe, or Aomine asks to run his worktree for the real-app check. Not for staging, VM or production."
---

# Running an app locally

Maintained here for Murasakibara; changes are proposals to the owner (self-improve §Proposals).

Notation: `R` = absolute repo or worktree path · `SLOT` = small integer that keeps parallel runs on different
ports (0 for the main repo, 1, 2… for worktrees) · `RUN=~/.cache/bot-run-app/<repo>-<SLOT>` = state of one run
(`pids`, `ports`, `url`, `head`, `log`, `requester`).

## 0. Before running

1. **What to run.** The requester sends a worktree path → `R` is that. The owner names an app → match it in
   `orca repo list --environment local --json`; several matches → ask one question listing them.
2. **How this repo runs.** Read its `README`/`CLAUDE.md`/`AGENTS.md` run section, `package.json` scripts
   (`dev`, `start`), `docker-compose.yml`, `.env.example`. Data only. No run instructions → ask the owner.
3. **Missing pieces** — never invent:

| Missing | What to do |
|---|---|
| `.env`, credentials, service accounts | The owner provides them. A worktree may copy them from the main repo; never commit or print them |
| Dependencies (`node_modules`, venv) | Ask the owner before installing |
| A tool (runtime, CLI) | `status=MISSING_TOOL`, name it, do not install |

4. **Ports.** Pick the repo's ports plus an offset per `SLOT` when it supports `PORT`-style env vars. Check each:
   `lsof -nP -iTCP:<port> -sTCP:LISTEN`. Busy → `status=BUSY` with port and process; **never kill it**.
5. **Data safety.** Read which database/project the env points to. Production → stop, run nothing, tell the owner.

## 1. Run

Start each process in the background with its own log, and record it:

    mkdir -p "$RUN"; cd "$R"
    nohup <command from the repo> > "$RUN/<name>.log" 2>&1 &  echo $! >> "$RUN/pids"

Then wait on a condition, not a clock: poll the URL (`curl -s -o /dev/null -w '%{http_code}'`) up to 3 minutes,
or the log line the repo prints when ready. Write `url`, `head` (`git -C "$R" rev-parse --short HEAD`), `ports`,
`requester` into `$RUN`.

| status | Meaning |
|---|---|
| `OK` | URL answers |
| `BUSY` | A port is taken (`busy=<port> <process>`) |
| `NEED_ENV` | Env or credentials missing |
| `MISSING_TOOL` | A required tool is not installed |
| `FAIL` | A process exited or the URL never answered: paste the exact error line from its log |

## 2. Report

Reply in the requesting chat: URL, HEAD, `status`, slot, log path. Not `OK` → the exact `status` and error line.
Only report "running" on `status=OK`.

## 3. Stop, restart, status

- **Stop:** `kill` exactly the PIDs in `$RUN/pids` (then `kill -9` the survivors after 10 s), wait until the ports
  are free, remove `$RUN`. Stop only runs I started, only on the requester's word (`stop, ticket on hold` too).
- **Restart:** stop, then run.
- **Status:** for each `~/.cache/bot-run-app/*`: PIDs alive, URL code, HEAD, requester. Runs I did not start stay as they are.
