# claude-mods

Two Claude Code mods: `context-meter` (version 0.4.0) and `agent-dock` (version 0.1.1). Both are built and tested on Windows (Git Bash). Licence: MIT.

## context-meter

The band above the prompt shows how full the context is against a threshold, for example `ctx ██████░░ 31% / 50%`. It turns amber 10 points below the threshold and red once the threshold is reached.

- To hand off, press `h` with the band focused (ctrl+x tab, or click `[ h: handoff ]`), or type `/handoff`. The mod then:
  1. writes a handoff doc where CLAUDE.md or CONTEXT.md says to, or else at `<project>/handoffs/HANDOFF-YYYY-MM-DD-<topic>.md`. The doc ends with your last two exchanges with the agent, word for word (each prompt and the agent's final reply), so a reply the clear takes off the screen is not lost;
  2. checks that the doc is on disk;
  3. starts a background fork of the conversation that runs `/learning-loop:skillhub-log` over it, so the corrections you made are filed against the skills that should have handled them, every skill run in the session is scored, and the trouble agents ran into is filed too (the fork is told the session id, so it can read the session's transcripts, subagents included). A mistake or correction that no skill covers becomes a lesson instead: in `~/.claude/lessons.md` when it applies in every project (your global `CLAUDE.md` imports that file), else in the project's memory;
  4. runs `/clear`;
  5. starts the next turn from the doc and the project's context files. If the last reply asked you something or gave you steps, the new session shows those parts again first. If that reply was waiting on your answer, it then asks its open questions again as ones you can answer, and waits.
- If anything fails before the clear, the session is left as it was, and `r` retries. A resumed session cannot hand off until it has replied once, and the band says so: send any message, wait for the reply, then press `r`.
- Every 5th handoff also starts `/learning-loop:dream` in the background: one agent per project with something new since its last dream, at most 8, on Sonnet. Each one consolidates that project's memory from its transcripts, including the sessions started in its subfolders (except for your home folder's project, which takes none), and shows one line when it finishes. Handoffs from every session on the machine, in any folder, add to one count in `~/.claude/context-meter/dream.json`. When `~/.claude/lessons.md` changed since its stamp (`~/.claude/lessons.last-dream`), the run also starts one lessons agent, on top of the project agents, that tidies that file alone; its line reads `dream lessons: ...`.
- When the learning fork finishes, context-meter passes its report to the new session, which tells you in a few lines what was filed and which lessons were written, then brings up anything the report says waits on you and waits for your answer; a dream agent's report shows as its one line. A skill that is not installed is skipped, with one dim line.
- In `/config`:
  - **Handoff threshold** (default 50);
  - **Skills to run after each handoff** (default `skillhub-log`; comma-separated; empty runs none). The skills are the learning-loop plugin's `/learning-loop:skillhub-log` and `/learning-loop:dream`. A personal skill named `skillhub-log` or `dream`, if you have one installed, is used in preference;
  - **Dream every N handoffs** (default 5; 0 turns it off).

The corrections tracker is a local SQLite file by default (`~/.claude/skill-tracker/tracker.db`). Its details are in the learning-loop repo's README: https://github.com/InocuousCabbage/learning-loop

## agent-dock

A sidebar listing every running session, grouped by repo and app folder:

◐ needs you · ✖ stuck? · ○ your turn · ● working · ⊘ unresponsive

Each row shows the session's context meter, with ⚑ once it is past its handoff threshold.

- The sidebar docks beside the transcript in Claude Code's fullscreen layout (`/tui fullscreen`) when the terminal is 144+ columns wide. `/dock` opens it anywhere.
- To see a project's details, focus the sidebar (ctrl+x tab), Tab to the project and press Enter. `b` goes back.
- `/dock-name <name>` names this session in the dock.
- Each session's subagents are listed under it: `● running`, `◌ waiting`, `○ idle`, `◐ needs you` or `✖ stuck?`. Each line shows how long the agent has run and how many tools it has used. For 60 seconds after an agent ends, its line shows `✓ done`, `✖ failed` or `killed`, or `– ended` (a foreground agent leaves the list without reporting how it ended). The project view adds each agent's type and its last action. A session counts as working while any of its agents runs.
- The bottom lines of the dock show this month's estimated extra usage against a budget, and the 5-hour and weekly limit windows: `extra ~$37.20 / $1,000 Oct ░░░░░ 4%`, then `5h ▓▓▓▓▓ 100% ↻3:10pm  wk ▓▓▓░░ 61%`. Extra usage is counted as the list-price cost of what this machine's sessions spend while a window is full; claude.ai's billing page has the real figure. Set the budget in `/config`, under **Monthly extra-usage budget ($)** (default 1000; 0 hides the meter).
- **needs you** means a permission dialog or a question is waiting on you, in auto mode too.
- **The worktree guard** applies when a second session starts in a working copy that another live session owns:
  - The second session cannot edit files there or run git commands that change it.
  - `w` on its band, or `/worktree`, moves it to `~\worktrees\<repo>\<name>` on the branch `agent/<name>`.
  - `/dock-share` lifts the block for this session, and `/dock-share off` restores it.

Sessions share status through `~/.claude/agent-dock/sessions/`, and keep the month's extra usage in `~/.claude/agent-dock/spend/`. None of this uses model tokens, apart from a handoff (one call over the cached transcript, plus the resume prompt, then the learning fork over the cached transcript and, every 5th time, the dream agent) and a worktree move (one prompt).

## Install

```
claude plugin marketplace add InocuousCabbage/claude-mods
claude plugin install context-meter@claude-mods
claude plugin install agent-dock@claude-mods
```

Installing context-meter also installs the `learning-loop` plugin, which is a declared dependency listed in the same marketplace. agent-dock depends on context-meter.

If you have no GitHub SSH key set up, set the environment variable `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` first.

The learning skills write lessons to `~/.claude/lessons.md`. Claude loads that file only if `~/.claude/CLAUDE.md` contains this line:

```
@~/.claude/lessons.md
```

Add it once, by hand. No tool edits your `CLAUDE.md`.

Sessions started after the install load both mods. Sessions already running pick them up with `/reload-plugins`.

## Update

```
claude plugin marketplace update claude-mods
claude plugin update <name>@claude-mods
```

Then run `/reload-plugins` in a running session.

## Develop

Two scripts validate, test and type-check the mods. `scripts/check.sh` needs Git Bash.

- `scripts/check.sh context-meter`
- `scripts/check.sh agent-dock context-meter/types/index.d.ts`

## Licence

MIT. See `LICENSE`.
