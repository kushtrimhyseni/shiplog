# shiplog

A Claude Code plugin that writes your ticket log for you. At the end of the day
you run one command. It reads that day's Claude Code sessions and git history on
your machine, drafts one entry per finished ticket (what the problem was, what
fixed it, and why), shows you the draft, and posts the entries you approve to a
Work Log artifact on claude.ai with a day-by-day log and charts. New pages start private.

```text
/shiplog:today                 draft and post today's entries
/shiplog:today yesterday       or another day: yesterday, 2026-12-03
/shiplog:today settings        show saved settings without reading sessions
/shiplog:note [what you did]   note work that leaves no commit: a call, a review, a deploy
/shiplog:standup [project]     a standup update since your last standup, ready to paste
/shiplog:standup days mon wed fri   say once which days you have standups
/shiplog:watch                 pilot: ask about the work soon after you commit here, and log it on a yes
/shiplog:watch stop            end the watch
```

Each finished ticket becomes one row in the log. A row opens to show the
problem, the fix and the reason, and the totals stay beside it:

![The Work Log page in its dark theme: a grid of daily activity, figures for the last 90 days, the log as a table with one ticket opened, and tickets by project and by type](docs/work-log-entries.png)

The page follows your system's light or dark setting:

![The same Work Log page in its light theme](docs/work-log-stats.png)

Both pictures show invented sample data. Your own page starts empty.

## Notes during the day

Calls, reviews, deploys and investigations rarely leave a commit. Note them
when they happen:

```text
/shiplog:note Call with the Kestrel team about the launch date, 45 min
/shiplog:note Reviewed the PR for ACME-7244
/shiplog:note
```

The last one, with no text, lists today's notes. Notes stay on your machine
until you run `/shiplog:today`, which shows them next to the day's git work. A
note that names a ticket you also committed to goes into that ticket's entry;
any other note becomes an entry of its own. As with everything else, nothing is
posted until you approve it. A note that only plans work, such as "look into
the cache tomorrow", stays on your machine until you log it or explicitly drop it.

A note is filed under the repository of the folder you wrote it in. A note
written outside a repository is asked about at the end of the day. Notes are
kept to one line of up to 500 characters, at most 30 a day, and go through the
same secret redaction as the rest. Redaction sometimes catches an ordinary
word after "password:" or "token:", and the rest of the line after "passphrase:"; when it changes a note, the command shows
you what was stored. Notes from a day you never logged are pointed out on the
next run, and a note written while the end-of-day draft is on screen is kept
for the next run.

## Standup

```text
/shiplog:standup
/shiplog:standup Kestrel
/shiplog:standup --project Days Off
/shiplog:standup days
/shiplog:standup days mon wed fri
/shiplog:standup since 2026-12-01
```

Writes a standup update you can paste into chat:

- **Done**: the entries in your Work Log since your last standup. Tell it
  once which days you have standups, with `days mon wed fri`, and each update
  covers the work from the previous standup day up to yesterday: Monday's
  covers Friday and the weekend, Wednesday's covers Monday and Tuesday. With
  no days set, it covers the last day before today that has entries. `since
  <date>` sets the start for one update.
- **Today** uses the latest day with sessions or outside commits in the
  previous seven calendar days, plus today's notes. Later commits suppress
  stale suggestions. Unknown Git states are reported as unverified.
- **Blockers**: "none", unless a note names one. Claude asks whether to add
  any.

Bare `days` shows the schedule. Use `days off` to clear it and `--project Days Off`
to select that project. The queue uses the same dates as published work.
A matching entry appears once. When a different version of a published entry is queued,
the update uses the published one and Claude tells you that another is queued. A correction
you queued is in the standup once it is posted.
Without a schedule or prior publication the latest prior queued day is used.

With a project name, the script filters sessions, commits and notes locally.
It leaves out your prompts and Claude's closing notes, which can be about another project,
so open work is named by its ticket, branch and commits.
The settings document still enters the conversation. A manual copy of the
data block includes all projects and requires your consent. The name is the one
your Work Log shows: a name that stands for several repositories in the page's
settings covers all of them. Capitals and the spaces inside a name count, as
they do on the page: `Acme` and `ACME` are two projects, and so are `A  B` and
`A B`. A name typed with other capitals or spaces is
taken when it can mean only one project; when it can mean more than one,
Claude asks which. Nothing is posted or
saved: the update is text for you to copy.

## Watch

`/shiplog:watch` is a pilot. It watches the checkout your session works in
and asks in the session a few seconds after you commit there, whether the
commit came from Claude, a terminal or an editor. Commits made before you
start it are ignored. Commits and amends made in quick succession are
reported once, six seconds after the last of them.

Only commits you made are reported, on any branch of the checkout. A commit
made there under another Git identity than the checkout's `user.email`, such as
a colleague's or a bot's, is not reported; nor is one of yours made with
another address, for example before you changed `user.email`. A branch
switch, a pull, a merge, a rebase or a reset is not, and neither is a commit
you reset away before the report. An amend counts as the commit it made. A
commit on another branch that you leave again within two seconds is reported
together with your next one. The plugin reads this from git's local history (the reflog). When that history
does not tell, as with the reflog switched off or a conflict you resolved with
`git commit` in the middle of a rebase, there is no report. The same holds for
commits on a detached `HEAD` after a rebase there, until the next checkout.

Claude shows the ticket and the commits and asks whether the task is finished.
If it is, Claude asks for what is missing, such as a ticket id that was only
guessed from the branch name or the reason for the change, and shows a draft
of the entry. Commits with one ticket on one day are one task, also from two
branches; work on either side of midnight is a task for each day.
Claude asks about one task at a time, and while it is busy it finishes your
work first. "Later" saves nothing and hides nothing: `/shiplog:today` still
offers the commits, and your next commit for the task asks again. The draft
never holds hours you did not state.

Once you have seen the draft, you choose: post it now, queue it on this
machine, or leave it to `/shiplog:today`. "Finished" alone posts nothing. A post
takes the same steps as in `/shiplog:today`, with a final yes to the exact
text, the destination and who can see it. Claude asks that last question for
every post. When you commit again that day for a
task that is already logged, Claude asks whether to update its entry: the page
shows the new version in place of the earlier one. `/shiplog:today` can offer
the same commits again. It finds an entry that is already on the page and posts
nothing over it unless you say so.

- It needs an interactive session (not `-p`) of a Claude Code version that
  runs plugin monitors, started in a folder of the checkout. It was tested on
  Claude Code 2.1.347. When the monitor does not answer, the command says
  that the watch is not on.
- When a report arrives, Claude runs one shiplog command to read it. Unless
  your permission mode or your permission rules allow that command, Claude
  Code asks you first, for every report: your approval of `/shiplog:watch`
  covers only the turn that started it. In auto mode the command ran without
  a question. A post runs several more commands, writes working files and uses
  the artifact tools, and each of these can ask too.
- `/shiplog:watch stop` ends it, and so does closing the session. Starting it
  is not a yes to any draft or post.
- The watch belongs to the checkout, not to one session, so a stop still
  reaches it after `/clear`. A stop in one window stops it in every window on
  that checkout, and a start wakes the idle monitor of another window.
  Starting a watch that is already on changes nothing about it: a commit that
  waits to be reported is still reported. If two
  windows watch the same checkout, the first to report a change gets the
  notification. Shiplog suppresses reports of the same tip for 12 seconds.
- Each commit is asked about once, in the first report that Claude reads, even
  when the reports of two windows overlap or an amend follows the commit.
  The same report read again, for example after `/clear`, shows its commits
  again. A report that was read and then left without an answer is not offered
  again by the watch: `/shiplog:today` still finds its commits.
- The report, the command Claude runs for it and what Claude says about it are
  left out of work summaries and session time. When a report arrives while
  Claude is busy, or the talk goes on after your answer, that depends on
  Claude beginning its words with `shiplog watch:`, as it is told to. The
  commands and working files of a post are left out too, when Claude runs each
  command on its own, as it is told to. Still counted: a sentence Claude writes
  before it runs a command, the artifact tools in a post, and your own answers.
  Answers that follow each other closely count as time, so a post you talk
  through counts about as long as the talk took.

## What counts as finished

A conversation about a ticket is not a finished ticket, so the plugin looks for
evidence:

- The ticket id comes from the branch name: `feature/ACME-7244-vat-export`
  gives `ACME-7244`, and an issue number such as `feature/486-part-page`
  gives `#486`.
- A branch counts as finished work when you made commits on it that day, on
  that machine. The plugin reads this from git's own local history (the
  reflog), so commits that arrived through a merge, a pull or a rebase onto
  another branch are not counted as yours, and neither is a stash. A commit
  made in the checkout under another Git identity than its `user.email`, such
  as a colleague's or a bot's, is left out, and the digest says how many were.
  So is one of yours made with another address; it counts again once the
  checkout's `user.email` (or `committer.email`) is that address. Without
  either in the checkout, every commit made there counts.
- A commit you later squashed, reworded or rebased still counts, as the commit
  the branch holds now. A commit you reset away, or deleted with its branch,
  does not. A branch you merged and deleted is counted once, under its own
  name.
- A branch that is fully pushed to a remote, or whose work a remote branch
  already holds after a merge, is marked as such.
- Work with no commits is listed separately and not logged unless you say so.
- Commits you made that day without a Claude Code session are found too: on
  other branches, in other repositories you used with Claude Code in the last
  30 days, and in the repositories under the folders you list in `repoRoots`.
  They are offered separately and logged only if you say so.
- A session started in one repository that commits in another, such as a
  front end session that also changes a backend service, has only the first as
  its folder. The other is found only if it is under `repoRoots`.
- Work on `main`, or on a branch with no id, is offered with a question about
  its ticket.
- If git is missing, or a folder no longer exists, the plugin says so. It does
  not report that as "nothing was committed".

The draft lists the commits each entry rests on. Before posting, review
the formatted entries, destination, owner and sharing. An existing
page may already be shared. If the destination changes, review it again.
You can approve local queueing without publishing.

## Projects

Each entry is filed under the repository it came from, named as GitHub or
GitLab names it: the last part of the repository's `origin` address, such as
`Juniper` for `git@github.com:you/Juniper.git`. A project you cloned
into a folder with another name, or on another machine, is still one project.
A repository with no remote is named after its folder. Labels longer than
80 characters are shortened with a stable hash suffix. Check the spelling
against older rows before making a correction. Only the name is used:
the address itself, which can hold a user name or a token, is never passed on.

The Work Log has a project filter and a chart by project. The first three
projects in your log each get a marker of their own beside their name. "Copy as text"
copies what the filters show, so a copy made with one project selected holds
only that project's entries. Renames follow the selected repositories.
A merge or split that changes the selection disables copying until you choose again.

Entries logged without a repository, such as work you add by hand, fall back to
their ticket's letters (`ACME` for `ACME-7244`), or to "No project". A
project split across several repositories, such as a front end and an API,
shows as one project per repository, unless you give them one name in the
page's settings (below).

## Work Log settings

The owner of a Work Log sees a Settings button on the page. Everyone the page
is shared with sees the settings take effect; only the owner can change them.
If you gave the page's database a stricter rule for who reads
`config/settings`, shiplog keeps it, and people below that level see the page
with its default names and links.

- **Ticket links.** Give the letters your ticket ids start with and your
  tracker's address with `{ticket}` where the id goes, such as
  `https://acme.atlassian.net/browse/{ticket}`. Each `ACME-7244` on the page
  then opens that ticket. Issue numbers such as `#12` are linked per
  repository, such as `https://github.com/you/juniper-web/issues/{ticket}`,
  by its exact name: `Acme` and `ACME` can be two clients. Pages before
  template 13 saved these in lower case. When such an address may belong to a
  repository spelled with capitals, the settings form shows it on that
  repository's row with a button to use it there, and the page links it only
  after you save that. Only `https://` addresses are accepted. No API key is needed or stored: the
  link opens in your browser, where you are already signed in.
- **Project names.** Give several repositories the same name, such as
  `Juniper` for `Juniper-web` and `Juniper-api`, and they show as one
  project in the filter, the charts and "Copy as text". Each entry keeps its
  repository, so `#12` in each is still two entries with two links.
  `/shiplog:standup Juniper` covers both. Leave a name empty to undo it.
- **Date format.** The page's own (`Thu 3 Dec 2026`), US, or your browser's.

The settings are kept in the artifact's own database, not in the page's HTML,
so posting entries and updating the page never change them. `/shiplog:today`
turns the database on when it creates the page, or when it updates an older
page with your agreement. A page that uses its database gets no automatic
preview picture; set one from the Share menu if you want one.

The range and figure you last picked are remembered in your browser, for you
only.

## Requirements

- For [Claude Code artifacts](https://code.claude.com/docs/en/artifacts),
  sign in with `/login` on Pro, Max, Ultra, Team or Enterprise. Use the
  Anthropic provider and a session where organization policy permits
  artifacts. API keys, gateway tokens and cloud-provider credentials
  cannot publish. In headless mode (`-p`) artifacts are off by default.
- Node.js 18 or later.
- git, for the commit checks.

shiplog works in Claude Code only. It reads Claude Code's session files and
posts to a claude.ai artifact, so it does not work in other coding agents such
as Codex, even where they can install a Claude Code plugin.

If artifacts are unavailable in a session, Claude offers to queue the entries on
the machine and queues them on your yes. A post you said yes to that then fails
is queued without asking again. The next run offers queued entries again.
If the queue cannot be written either, Claude names the file in the plugin's data folder that keeps them, with
secrets hidden, until you ask Claude to queue them. Standup can summarize just the
local queue with your consent. If database tools are unavailable, page
settings may be unavailable and standup falls back to repository names. A
standup for one project then first asks whether the name you gave is a
repository's, since a name on the page can stand for another client's
repository.

## Install

To try it for one session without installing, clone this repository and start
Claude Code with its `--plugin-dir` option pointing at the clone.

From the marketplace in this repository:

```bash
claude plugin marketplace add kushtrimhyseni/shiplog
claude plugin install shiplog@kushtrimhyseni
```

## Updates

Each release has a version number, a `v<version>` tag in git, and an entry in
[CHANGELOG.md](CHANGELOG.md). `claude plugin update shiplog@kushtrimhyseni`
installs a new release only when the version changes, not on every commit. To
see exactly what a release changes before you install it, compare the tags,
for example `git diff v1.0.0..v1.1.0` in a clone of this repository.

Auto-update is off for this marketplace unless you turn it on, so nothing
changes on your machine until you run the update yourself.

When you start or resume a session and a newer release is out, shiplog says so
in the terminal, with the command to run. It looks at most once a day, so a new
release can take a day to show, and the line returns each session until you update. To
turn this off, set `SHIPLOG_UPDATE_CHECK=0` in your environment, or under `env`
in `~/.claude/settings.json`. It is also off when
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set.

On the first run the command asks whether to create a new Work Log artifact from
the bundled template or to use one you already have. A new artifact starts private in
your own claude.ai account. The plugin's author has no
access to it.

## What the plugin runs

The plugin has four commands, one hook and no MCP servers. The hook runs `scripts/update-check.mjs` when a session
starts or resumes. At most once a day it downloads this repository's public `plugin.json` from
`raw.githubusercontent.com` to compare version numbers, waiting two seconds at most. It is the only part of the
plugin that contacts the network, it sends none of your data, and it installs nothing.

Three of the commands start no background
process. `/shiplog:watch` starts one: a monitor that Claude Code runs outside its sandbox, with your
permissions, until the session ends. While the watch is on, the monitor runs `git rev-parse` in the watched
checkout every two seconds to read which commit `HEAD` names. When that has changed and then stayed the same
for six seconds, it looks in git's local history for commits you made, with the read-only commands named below,
and prints one line to the session if there are any. The line holds fixed words, a command and an event id,
and nothing of a commit. After `/shiplog:watch stop` the monitor is still there until the session ends, but
reads nothing of the checkout. Disabling the plugin in the middle of a session does not end a monitor that is
running; closing the session does.

When you run `/shiplog:today`, `/shiplog:note`, `/shiplog:standup` or `/shiplog:watch`, Claude runs the bundled script
`scripts/digest.mjs` (with its modules in `scripts/lib/`) with Node.js. The script reads local files and runs
read-only git commands (`rev-parse`, `log`, `rev-list`, `for-each-ref`,
`merge-base`, `symbolic-ref`, `diff-tree`, `config --get`, `config --get-regexp`). It never changes a repository, never contacts the network and
installs nothing. git is started with only the environment variables it needs
to run, so nothing else from your shell is passed to it. The script's `--transfer` mode accepts a JSON request
for an artifact download or a fresh scratch folder for publishing. Claude
uses artifact tools to publish the exact entries and destination you approved. See
[PRIVACY.md](PRIVACY.md).

## What it reads, and what leaves your machine

`scripts/digest.mjs` reads the session files Claude Code keeps under
`~/.claude/projects/` and runs read-only git commands in the repositories your
sessions touched in the last 30 days. It has no network code and no dependencies.

Those session files hold everything from your sessions, including anything a
tool printed. The script passes Claude a reduced summary only:

- your own prompts, cut to 240 characters each
- the last two notes Claude wrote per branch
- which git operations were run (such as `git commit`, `git push` or
  `gh pr create`), without the rest of the command, and the subjects, short ids and times of that
  day's commits
- names of edited files and branches, and the full folder path of each
  repository, which includes your account name and the folders above it
- when each session started and ended, how long it was active, and your time
  zone
- for commits made without a session, in any repository used with Claude Code
  in the last 30 days: its folder path, the branch and the commit subjects
- each repository's name as its remote names it (never the remote's address)
- entries you approved earlier that are still queued, and the address of your
  Work Log
- the notes you wrote that day with `/shiplog:note`, and how many notes are kept
  for other days

The prompts, notes, commands, commit subjects and file names go through secret
redaction: common API key and token formats, passwords in `key=value` form,
what follows a passphrase label up to the end of the line, passwords on
command lines and in sentences such as "the password is hunter22",
`Authorization` headers, credentials in URLs, private keys, and long random
strings. When the quote in front of a password never closes, everything after
it is hidden. It does not
catch everything: a short password such as `password=123456`, the words
after the first one in `password: correct horse battery`, and a random
string with no label that holds only lower-case letters and digits, or a
`/`, stay readable. One such string with a `/` is hidden: 40 characters with
a digit and both cases, the shape of an AWS secret key. Names such as `credentials`
and `ENCRYPTION_KEY` are hidden when their value is at least 8
characters with a digit in it, or very long. The texts of an entry you approved go through the same redaction once
more before it is posted or queued; if that changes an entry, you are shown
the new wording and asked again. Queued entries and saved notes go through it
again every time they are read, so text saved by an earlier version is hidden
by today's rules before you see it and before it is posted. Entries already
on the page go through it when the page is rebuilt and when
`/shiplog:standup` reads them.
Branch names, folder paths and repository names are passed as they are. The whole
summary is capped at about 24,000 characters.

Redaction is best effort and will miss things. Read the draft before you
approve it. A post reaches everyone who can view the selected artifact. When you post a corrected version of an entry, Claude
offers to rebuild the page without the earlier line, which otherwise stays in
the page's HTML. Earlier versions of the artifact are kept by Claude and may
still hold it, so a credential that reached the page has to be changed. The page's settings (ticket link addresses, project names,
date format) are kept in the artifact's database. Existing read restrictions
are preserved. New settings default to viewer read access and owner writes. `/shiplog:standup` reads them
from there, to name projects as the page does. Check that your employer allows ticket details to be kept
there.

Entry text is escaped before it is written into the page, so text such as
`</script>` in an entry cannot break the Work Log or run in it.

## Security

What protects you:

- The script reads and writes only what is described above. A file it reads
  or writes for Claude, such as the approved entries or a copy of your page,
  must be a plain file directly in the plugin's data folder. The only
  exception is an artifact transfer using temporary storage. The helper
  refuses linked files and creates a new folder for publishing. The data folder, with the settings, the queue, the
  notes and the working files of a run, is readable by your user account only
  on macOS and Linux. A run that would write there first checks this, and
  stops when another account could open the folder.
- git runs without a shell, with the settings that could make a repository
  run a program switched off, and with only the environment variables it needs.
- The Work Log page shows every entry as text, never as markup, and loads
  nothing from another site. Its settings are checked before use: a ticket
  link must be an `https://` address with `{ticket}` after the host, so a
  ticket id cannot change which site a link opens, and a setting of the wrong
  kind is ignored.
- Nothing is posted until you approve the draft.

What it does not protect against:

- **Text that tries to give Claude instructions.** The summary can hold text
  written by someone else: a file name, the subject of a commit you picked up
  from another branch, or something a tool printed that Claude repeated. The
  instructions tell Claude to treat all of it as data, and you approve what is
  posted, but that is a rule Claude follows, not a guarantee. Read the draft.
- **Secrets the redaction does not recognise.** Folder paths, branch names
  and repository names are passed as they are, and redaction is best effort.
- **A compromised account.** Whoever controls this repository controls what
  the next release contains. Read the changelog and the change before you
  update.

To see what the script finds without the text of any message, run:

```bash
node scripts/digest.mjs --inspect
```

It prints the names of the fields it found and of the tools that were used,
MCP server names included, and the folder it read.

## Limits

- It sees Claude Code sessions on the machine where you run it, and commits
  made on that machine. Run it on each machine you worked on; entries with the
  same date and ticket are not posted twice.
- A repository you have never opened in Claude Code, or not in the last 30
  days, is not looked at unless it is under a folder in `repoRoots`. Only the
  40 most recently used projects and 60 repositories under `repoRoots` are
  checked, and at most 8 branches with such commits are listed; the command
  says so when a limit is reached.
- It cannot see work that never reaches git, such as reviews and meetings,
  unless you note it with `/shiplog:note` or tell Claude when it shows the
  draft.
- A commit is evidence of work, not proof that a ticket is finished. The draft
  lists the commits each entry rests on, so check them before you approve.
- The exact repository label scopes local issues (`#12`) and unticketed
  work. Use distinct labels for repositories with the same name under
  different owners. The default label omits the owner. Shared tickets
  such as `ABC-12` still group across repositories.
- New unticketed entries use an `entryId`. Corrections retain it. Legacy
  rows without IDs use the title within the repository and day. A rebuild
  preserves rows whose titles become identical through redaction. Review
  changed or superseded lines before approving an upgrade to template 13.
  Earlier releases may already have discarded work that a migration cannot recover.
- Commits made outside Claude Code are found through each repository's own
  history of the folders you used with Claude Code. A commit made in a second
  working folder of the same repository (`git worktree`) that no session used
  is not offered.
- A branch counts as pushed when its upstream holds its work, or, when it has
  no upstream, when any remote branch holds it. A branch whose upstream is
  behind while another remote branch already holds its work is shown as not
  pushed, so the standup may suggest pushing it.
- Claude Code deletes session files after 30 days by default, so older days
  cannot be rebuilt.
- The session file format is not documented and may change. The command warns
  when the files do not look as expected; run `--inspect` and open an issue
  with the field names it prints. Remove the `root` line first: it holds your
  home folder path.
- Ticket ids are read from branch names. An id that is only a guess, such as
  `#404` from `fix/404-page`, is shown to you for confirmation. Set
  `ticketPattern` if your ids do not look like `ACME-1234` or `#486`.
- The page is a copy of the template taken when your Work Log was created.
  When a plugin update changes the template, the command offers to move your
  entries onto the new one. For that it works from a copy of the page that
  Claude makes, and a copy can lose a line. So the page shows a check value
  beside its entry count, such as `check 231-3fa9c012`: the number of lines
  it holds and a sum over their text. The command asks you to read it out,
  and builds nothing when its copy gives another value. A page on an older
  template shows no check value until it is updated once: for that update
  only the number of entries is compared.
- Rebuilding the page, to move it onto a new template or to take an earlier
  version of an entry off it, reads the whole rebuilt page into the
  conversation: Claude Code's artifact tool has Claude read a file it did not
  write before it publishes it. The template alone is about 80 KB, so each
  rebuild costs that much context.
- The log lives inside one page. At about 500 bytes an entry, it reaches 1 MB
  after roughly 2,000 entries. Start a new Work Log artifact each year if you
  log heavily.
- The charts count tickets, not time. `hours` is recorded only when you state
  it, or when you turn on `recordSessionTime`, which measures activity in
  Claude Code and not time worked. Such entries are labelled "in session".
- Commands serialize changes to the queue, notes and settings with a
  local lock. An active writer keeps its lock while paused. A competing
  command times out after three seconds. A lock whose writer has ended is
  reclaimed after a second. One that names no writer is reclaimed after 30
  seconds. A command killed while it reclaims a lock leaves a short-lived
  marker, which the next command removes after two seconds.
- CI runs the digest tests on Linux, macOS and Windows with Node 18,
  22 and current LTS. Some POSIX permission and Git wrapper checks skip
  Windows. The install and browser checks run on Linux.

## Settings

Use the settings command before drafting.

```text
/shiplog:today settings show
/shiplog:today settings set repoRoots ~/code
/shiplog:today settings set recordSessionTime true
/shiplog:today settings clear recordSessionTime
```

From a checkout, this shell example uses the marketplace installation's data folder.

```bash
DATA="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/data/shiplog-kushtrimhyseni"
node scripts/digest.mjs --data-dir "$DATA" --set ticketPattern='(?:^|/)(T\d{4,})'
```

That example reads `T10482` from `feature/T10482-login`. An id captured
without a `#` in front is treated as one ticket across all repositories, so
two repositories with the same id on the same day make one entry.

| Setting | Meaning |
| :-- | :-- |
| `artifact` | Address of your Work Log artifact |
| `ticketPattern` | Regular expression for ticket ids in branch names, when yours do not look like `ACME-1234`. The first capture group is used if there is one |
| `recordSessionTime` | `true` to fill `hours` from session activity |
| `standupDays` | The days of the week you have standups, such as `mon,wed,fri`. `/shiplog:standup days mon wed fri` sets it |
| `repoRoots` | Folders to look in for commits made outside sessions, separated by commas, such as `~/code,/srv/services`. Each folder, when it is a repository, and every repository directly inside it are looked at, up to 60. Full paths or paths that start with `~`; a folder that does not exist is refused. Ask Claude to set it, or run `--set 'repoRoots=~/code'`; `--set 'repoRoots='` clears it |

## Development

```bash
node tests/run.mjs          # builds throwaway repositories and session folders, then checks the digest
node --test tests/release.mjs
node tests/install.mjs       # Claude Code CLI, isolated local profile
node tests/browser.cjs       # Playwright with Chromium, see the CI job
```

Before release, follow the [private artifact smoke test](docs/release-check.md).

Layout:

```text
.claude-plugin/plugin.json        manifest
.claude-plugin/marketplace.json   lets the repository be added as a marketplace
skills/today/SKILL.md             the /shiplog:today command
skills/note/SKILL.md              the /shiplog:note command
skills/standup/SKILL.md           the /shiplog:standup command
skills/watch/SKILL.md             the /shiplog:watch command
skills/watch/review.md            what Claude does when the watch reports commits
scripts/digest.mjs                reads sessions and git, prints redacted JSON
scripts/lib/                      the script's modules, one per area
scripts/update-check.mjs          says when a newer release is out
hooks/hooks.json                  runs the update check when a session starts
templates/work-log.html           the Work Log artifact page
PRIVACY.md                        privacy policy
CHANGELOG.md                      what each release changed
tests/run.mjs                     tests
docs/                             the pictures in this README, made from sample data
.github/workflows/test.yml        runs the tests on Linux, macOS and Windows
```

## Licence

MIT
