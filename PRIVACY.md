# Privacy policy for the shiplog plugin

Last updated: 4 December 2026 (version 1.0.0)

The shiplog plugin runs entirely on your computer and inside your own Claude
Code session. Its author runs no server, receives no data from the plugin, and
has no access to your Work Log.

## What the plugin reads

When you run `/shiplog:today`, a script bundled with the plugin
(`scripts/digest.mjs`) reads, on the computer where you run it:

- the Claude Code session files for the chosen day, under
  `~/.claude/projects/`. These files can contain anything that appeared in your
  sessions, including personal data and secrets
- the first lines of one session file per project used in the last 30 days, to
  learn which folders you have worked in
- the git history of the repositories in those folders, using read-only git
  commands, and the address of each repository's remote, from which only the
  repository's name is kept
- its own settings file, its queue of approved entries and your notes

When you run `/shiplog:note`, Claude writes your note to a file in the
plugin's data folder, and the script reads that file, removes secrets it
recognises, saves the note with the date, the time and the name of the
repository you are working in, and deletes the file. It reads no other file
for a note.

When you run `/shiplog:standup`, Claude saves a copy of the entries in your
Work Log page to the plugin's data folder, the script reads the entries of the last logged day
from it, and Claude deletes the copy. It also reads that day's sessions and
today's notes as described here. The update is shown to you only.

The script has no network code. It does not read any other file.

## What reaches Claude

The script prints a reduced summary, which becomes part of your Claude Code
conversation in the same way as any other command output:

- your own prompts from that day, shortened to 240 characters each
- the last two notes Claude wrote for each branch
- the git commands that were run, and the subjects, short ids and times of
  that day's commits
- the names of edited files and branches, and the full folder path of each
  repository, which includes your account name and the names of the folders
  above it
- when each session started and ended, how long it was active, and your time
  zone
- for commits made without a session, in any repository used with Claude Code
  in the last 30 days: its folder path, the branch and the commit subjects
- each repository's name as its remote names it, never the remote's address
- entries you approved earlier that are still queued, and the address of your
  Work Log
- the notes you wrote that day with `/shiplog:note`, and how many notes are
  kept for other days

Prompts, notes, commands, commit subjects and file names are passed through
automatic redaction of common secret formats before they are printed.
Redaction is best effort and can miss a secret or a piece of personal data.

How Anthropic handles the content of your conversations is governed by your
agreement with Anthropic, not by this policy.

## What is stored, and where

- **On your computer:** a settings file holding the address of your Work Log
  and your preferences, a queue
  of entries you approved that could not be posted yet, your notes until the
  day they belong to is logged, and, if a line of
  the queue or the notes was ever damaged, a file holding the damaged lines.
  While a standup is being written there is also a copy of the entries in
  your Work Log page, which the command deletes when it is done. While a run is in
  progress there is also a working file holding the day's approved entries;
  the command deletes it when it has posted or queued the entries, and a run that stops early can leave them behind. All of
  these are in the plugin's data folder under `~/.claude/plugins/data/`. On
  macOS and Linux the files the plugin writes there are readable by your user
  account only. They are removed when you uninstall the plugin.
- **In your claude.ai account:** the entries you approve are published to a
  Work Log artifact that you own. It is private to you unless you choose to
  share it. Each entry holds a date, a ticket id, a repository name, a
  title, a type, short descriptions of the
  problem, the fix and the reason, and hours if you stated them or turned on
  `recordSessionTime`.

Nothing is posted without your approval of the draft in the conversation.

The Work Log page itself is self-contained. Opening it loads nothing from any
other site: no fonts, scripts, images or trackers.

## What is sent to anyone else

Nothing. The plugin does not send data to its author or to any third party,
and it includes no analytics or telemetry.

## Your control

- Review and edit every entry before it is posted.
- Delete entries by editing your Work Log artifact, or delete the artifact.
- Uninstall the plugin to remove its settings, queue and notes.

## Your responsibility

Session files and ticket descriptions can contain your employer's or your
clients' confidential information. Check that you are allowed to keep such
details in your claude.ai account before you post them.

## Contact

Questions and reports: https://github.com/kushtrimhyseni/shiplog/issues
