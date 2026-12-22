# Privacy policy for the shiplog plugin

Last updated: 22 December 2026 (version 1.7.0)

The shiplog plugin runs entirely on your computer and inside your own Claude
Code session. Apart from a daily check for a newer version, described under
"What is sent to anyone else", it contacts no other server itself. Its author
runs no server, receives no data from the plugin, and has no access to your
Work Log.

## What the plugin reads

When you run `/shiplog:today`, a script bundled with the plugin
(`scripts/digest.mjs`, with its modules in `scripts/lib/`) reads, on the computer where you run it:

- the Claude Code session files under `~/.claude/projects/` that were changed
  on or after the start of the chosen day. Each such file is read in full, and
  the digest includes only events from the chosen day. Earlier records
  supply the working folder, branch and whether a plugin command was
  still running at midnight. When you
  log a day in the past, the files of every later day are read too. These files
  can contain anything that appeared in your sessions, including personal data
  and secrets
- the first lines of one session file per project used in the last 30 days, to
  learn which folders you have worked in
- the git history of the repositories in those folders, and of the
  repositories in and directly under the folders you list in the `repoRoots`
  setting, using read-only git commands, and the address of each repository's
  remote, from which only the repository's name is kept. The email address that
  git recorded for each commit made in a checkout is compared with that
  checkout's `user.email`, to leave out work done there under another identity,
  such as a colleague's or a bot's; neither address is kept or printed
- its own settings file, its queue of approved entries and your notes

When you run `/shiplog:note`, Claude writes your note to a file in the
plugin's data folder, and the script reads that file, removes secrets it
recognises, saves the note with the date, the time and the name of the
repository you are working in, and deletes the file. To do that it also reads
your other notes, to count that day's, and the git settings of the folder you
are in, for the repository's name. A note that is refused for its text, such
as an empty one, is deleted too. A file that is refused for its name or its
place, such as one that is not a draft of this run or is a link, is left
where it is. If removal fails after saving, the command reports the
remaining draft. It can contain the original text. Remove that draft
without saving the note again.

When you run `/shiplog:standup`, Claude saves a copy of your Work Log page (the
whole page when its artifact tool can download it, the entries alone when Claude
copies them by hand) to the plugin's data folder, the script reads the entries of the days since your last
standup from it, and from the queue of entries that are approved but not posted yet, and Claude deletes
the copy. Claude also reads the page's settings from the artifact's database
and saves a copy in the plugin's data folder, so that the script can name
projects as the page does, and deletes that copy too. It looks back up to seven calendar days for the most recent sessions
or outside commits, and reads today's notes. A queue-only standup skips
the remote page and settings. The
update is shown to you only.

With a project name, the script prints only that project's sessions, commits,
notes and warnings: the standup writes the project's repository names to a
working file of the run, which the script reads and Claude deletes after. The
script then prints none of your prompts and none of Claude's closing notes, since they can be about another project. It
also leaves out, and only counts, sessions in folders that no longer exist, and in folders git does not read as
repositories (a plain folder, or one whose git config names another folder as its working folder): such a folder is known
only by its name, and a folder's name can differ from its repository's. With git missing, or with `--no-git`, every folder is known only by its
name, and this check is not possible. The
page's settings are still read into the conversation. If you consent to a manual copy, the data block of every project
also enters the conversation. In
Claude Code, a downloaded page is saved as a file, and Claude does not read it
into the conversation.

When you run `/shiplog:watch`, Claude Code starts a monitor of the plugin: the
same script, running until the session ends, outside Claude Code's sandbox and
with your permissions. While the watch is on, it asks git every two seconds
which commit `HEAD` names in the watched checkout (`git rev-parse`). When that
has changed, it reads the checkout's local git history with the same read-only
git commands as `/shiplog:today`, to find out whether you made a commit.
That includes commit messages and, to recognise a commit you rewrote, the
changes a commit makes. It saves and prints none of that. It opens no file of
the project. After `/shiplog:watch stop` it reads nothing of the checkout.

The script has no network code. It does not read any other file. The check for
a newer version is a separate script, `scripts/update-check.mjs`.

## What reaches Claude

The script prints a reduced summary, which becomes part of your Claude Code
conversation in the same way as any other command output:

- your own prompts from that day, shortened to 240 characters each
- the last two notes Claude wrote for each branch
- which git operations were run (such as `git commit`, `git push` or
  `gh pr create`), without the rest of the command, and the subjects, short ids and times of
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

When you run `/shiplog:standup`, Claude also reads your Work Log's settings
(ticket link addresses, project names, date format) into the conversation.

Prompts, notes, commands, commit subjects and file names are passed through
automatic redaction of common secret formats before they are printed.
The title, problem, fix and why of an entry you approved are passed through
it once more before the entry is posted or queued, and you are shown any
entry it changed. Queued entries and saved notes are passed through it again
every time they are read, so one saved by an earlier version, before
redaction or under older rules, is shown and posted as today's rules leave
it. The files in the data folder keep the text as it was saved until the next
command that rewrites them: queueing, posting or dropping an entry, or
clearing notes. A line of the queue or of the notes that cannot be read is
moved to `pending-unreadable.txt` or `notes-unreadable.txt` in the same
folder, as it was and without redaction, so that nothing is lost. The plugin
never deletes those two files: delete them once you have read them. While
entries are being queued, a copy of them, after redaction, is kept in
`unqueued-<run>.json` in the same folder. It is removed once they are queued.
When queueing fails it stays, and is never removed by the plugin, so that the
entries you reviewed are not lost: queue it, or delete it. It stays too, holding
only those entries, when the queue holds another version of an entry, saved by
another window since this run read the queue: that version is not replaced
until you choose. To tell, a run keeps a copy of the queued entries it was
shown in `queue-shown-<run>.json`, a working file that is removed a day later. Entries already on the Work Log page are passed through it
when the page is rebuilt and when a standup reads them; until then the page
keeps them as they were posted. Redaction is best effort and can miss a
secret or a piece of personal data.

The monitor of `/shiplog:watch` prints one line into the conversation when you
have made commits: fixed words, a command and an event id, and nothing of a
commit. The answer of that command does hold what the commits say: the name of
the repository, the branches, the ticket ids found in their names, and the
subject, short id, time and number of the commits. The subjects are passed
through the same redaction. It holds no diff and no folder path, and nothing
of your sessions, your notes or the queue. Claude asks you about these commits
and can draft an entry in the conversation. Nothing is posted by that. The
command saves only the IDs of the commits it showed, so that another report
does not ask about them again.
Only when you then say yes to a post or to queueing does Claude read your
Shiplog settings, write the working files of a run, look at the entries that are
already queued before it queues one, and use your Work Log, with
the same steps, checks and redaction as `/shiplog:today`.

How Anthropic handles the content of your conversations is governed by your
agreement with Anthropic, not by this policy.

## What is stored, and where

- **On your computer:** a settings file holding the address of your Work Log
  and your preferences, a queue
  of entries you approved that could not be posted yet, notes until you post, queue or explicitly drop them, and, if a line of
  the queue or the notes was ever damaged, a file holding the damaged lines.
  While a standup is being written there is also a copy of your Work Log
  page (or of its entries) and of its settings, the name of the project you
  asked for and the names of its repositories, which the command deletes
  when it is done. While a note is
  being saved there is its draft, as you typed it, which is deleted once the
  note is stored. While an end-of-day run is in progress there is a working
  file holding the day's approved entries, deleted when the entries are
  posted or queued; when the page is rebuilt (moved to a newer template, or
  rebuilt without an earlier line), a copy of the whole page (of its entries alone when Claude copies them by hand), the
  rebuilt page and, when the same run posted entries before
  that, a file holding the lines it posted, all deleted once the published
  page has been read back and compared with the rebuilt one; and when a
  run checks who may change the page's settings, for that moment a copy of
  what the page declares (its capabilities and database rules), deleted when
  the check is done. Temporary files may also hold settings changes,
  download paths, reviewed entries, destination and audience metadata, and paginated copies of the redacted queue or standup.
  Each run asks the script for an id and names its
  working files with it, so that two Claude windows do not use the same
  file. The script refuses a working file under any other name; that a run
  uses the id it was given is an instruction Claude follows. A run that
  stops early can leave its working files behind: the next command that
  runs a day or more later deletes them. All of
  these are in the plugin's data folder under `~/.claude/plugins/data/`. On
  macOS and Linux the plugin makes that folder, and the files it writes there,
  readable by your user account only. It does so each time one of its commands
  runs. A note, a standup and an end-of-day run each ask for their id
  before they write their first file there. That command makes the folder
  private, then checks it: if another account can still open it, or it
  belongs to another account, the command stops without an id, says how to
  fix it (`chmod 700` and the folder), and Claude writes nothing there. That
  they ask first is an instruction Claude follows: a file written there
  before any command had run would have your system's default permissions.
  On Windows, the folder's own permissions decide and are not checked.
  Uninstalling the plugin removes them, as
  described under "Your control" below.
  To copy the page, Claude downloads it when its artifact tool can: the tool
  saves the page in Claude's own scratch folder first, and Claude copies it
  to the data folder and deletes the download at once. The same happens when
  the published page is read back. To publish the rebuilt page, Claude copies
  it for that moment into a new folder there, since the artifact tool usually sends
  no file from the plugin's data folder, and deletes that folder once the tool
  has answered. A new Work Log is created in the same way, from a copy of the
  empty page template. The transfer helper checks the temporary file or directory specified in
  a JSON request. The cleanup sweep covers only the plugin data folder. A run
  that stops between a copy and its deletion can leave a copy of the whole
  page there.
  For each checkout you watch, Shiplog uses a hash of the checkout path to
  name a switch file. The file holds a random request ID, a random ID of the
  watch since it was turned on, the on/off setting and its acknowledgement. A
  stop removes it. Closing a session without
  stopping leaves this file until the next stop for that checkout, or until
  uninstall. Each reported change saves the checkout path, the previous
  and current commit IDs and the time of each. A separate file per checkout
  stores the latest reported commit ID, the time and the process number of the
  monitor that reported it, to avoid duplicate alerts across windows. A third
  file per checkout stores the full ID of each commit a report showed, with the
  report's ID and the time, for at most two days, so that each commit is asked
  about once. These files contain no commit messages. The cleanup sweep removes
  event, duplicate-check and claims files older than a day.
  The check for a newer version keeps `update-check.json` in the plugin's data
  folder. It holds the time of the last check and the latest version number.
- **In your claude.ai account:** the entries you approve are published to a
  Work Log artifact. A new page starts private. An existing page can
  have other owners or viewers, including the public. Review the destination
  and sharing before posting. Each entry can hold a date, a ticket id, a
  repository name, an unticketed entry ID, a
  title, a type, short descriptions of the
  problem, the fix and the reason, and hours if you stated them or turned on
  `recordSessionTime`. When you post a corrected version of an entry,
  Claude offers to rebuild the page without the earlier line; until that is
  done, the earlier line stays in the page's HTML. The plugin removes only an
  earlier line of the same entry, and only from the current page: earlier
  versions of the artifact are kept by Claude and may still hold the text.
  A line the plugin could not read is kept in the page as a note, as it was
  unless redaction hides something in it, so it can still hold something
  redaction does not recognise.
- **In the Work Log artifact's database:** the settings you save on the page:
  ticket link addresses, project names and the date format. Whoever the page
  is shared with can read them; only you can change them. A stricter rule of
  your own for who reads them is kept: the plugin never changes who can read
  the settings, and only ever narrows who can change them, to you. (Versions
  1.2.0 and 1.2.1 replaced such a rule; see the changelog.) They stay until you
  change them or delete the artifact.
- **In your browser:** the range and figure you last picked on the page, for
  that browser only.

Nothing is posted without your approval of the draft in the conversation.

The Work Log page itself is self-contained. Opening it loads nothing from any
other site: no fonts, scripts, images or trackers. It reads its own settings
from its artifact's database on claude.ai, and does not ask who is viewing it
beyond whether the viewer is its owner, to show the Settings button.

## What is sent to anyone else

None of your data. The plugin does not send data to its author or to any third
party, and it includes no analytics or telemetry.

It makes one kind of request. When you start or resume a Claude Code session, and
at most once a day, it downloads the plugin's public `plugin.json` from GitHub
(`raw.githubusercontent.com`) to see whether a newer version is out. The request
holds nothing about you, your work or your installed version. As with any
download, GitHub sees your IP address. The author does not. To turn the check off, set the
environment variable `SHIPLOG_UPDATE_CHECK=0`. It is also off when
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set.

When you set ticket links, clicking a ticket id on the page opens your
tracker's address with that ticket id in it, in a new tab. The link is opened
without a referrer, so the tracker is not told which page it came from.

## Your control

- Review and edit every entry before it is posted.
- Delete entries by editing your Work Log artifact, or delete the artifact.
- Change or empty the page's settings with its Settings button, or delete the
  artifact.
- Uninstall the plugin to remove its settings, queue and notes. Claude Code
  deletes the plugin's data folder, under `~/.claude/plugins/data/`,
  only when you uninstall it from the last place it is installed, and keeps it
  if you uninstall with `--keep-data`. Check that folder if you want to be sure.

## Your responsibility

Session files and ticket descriptions can contain your employer's or your
clients' confidential information. Check that you are allowed to keep such
details in your claude.ai account before you post them.

## Contact

Questions and reports: https://github.com/kushtrimhyseni/shiplog/issues
