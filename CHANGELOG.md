# Changelog

Each release raises the `version` in `.claude-plugin/plugin.json` and is tagged
`v<version>` in git. For a marketplace hosted in git, as this one is,
`claude plugin update` installs a new release only when that version changes,
so you can read what changed here, and in the code
(`git diff v<old>..v<new>`), before you update.

## 1.7.0

New: shiplog says in the terminal when a newer release is out.

- When you start or resume a session and a newer release is out, one line
  names both versions and the command to update. It returns each session until
  you update. Nothing is installed for you.
- This is the plugin's first hook, and the first time it contacts the network.
  At most once a day, `scripts/update-check.mjs` downloads this repository's
  public `plugin.json` from `raw.githubusercontent.com` to compare version
  numbers. The request holds nothing about you, your work or your installed
  version. The script behind the four commands still has no network code. See
  "What is sent to anyone else" in PRIVACY.md.
- The session waits two seconds at most for the download. When it fails, for
  example offline, there is no error, and the next try is a day later.
- To turn the check off, set `SHIPLOG_UPDATE_CHECK=0`. It is also off when
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set.
- Versions before this one do not have the check, so the first release it can
  announce is the one after 1.7.0.

## 1.6.6

More fixes from the review of 1.6.2.

- Page template 14. `/shiplog:today` offers the update on your next post.
- Fixed: an issue link saved for one repository no longer opens for another
  whose name differs only in capitals, such as `Acme` and `ACME`. A link saved
  in lower case by an older page, with exactly one repository of another
  spelling on the page, is used only after you confirm it in the Settings
  form. Clearing a link in the form now removes the saved one.
- Fixed: when the page's settings could not be read, a standup for one
  project went on by repository names without asking, so another client's
  work could fill Done. It now stops and goes on by repository only after you
  say the name is a repository's.
- Fixed: a standup for one project no longer shows sessions in folders that
  no longer exist, or in folders git does not read as repositories. Such a
  folder is known only by its name, which can be another client's. They are
  counted instead.
- Fixed: two windows reviewing the same queued entry can no longer overwrite
  each other's newer version. A draft based on an older version is not
  queued: Claude shows both and asks.
- Fixed in `/shiplog:watch`:
  - work on one ticket on both sides of midnight is a task for each day;
  - running it again while a monitor is busy no longer turns the watch off;
  - a commit is no longer lost when git fails once while it is read, and a
    git that was missing is looked for again;
  - each commit is asked about once, across windows and after an amend.

## 1.6.5

The last fix from the review of 1.6.2.

- Fixed: a commit that a colleague or a bot made in your checkout under its
  own Git identity is no longer offered as your work by `/shiplog:watch` or
  `/shiplog:today`. Shiplog compares the address git recorded for each commit
  with the checkout's `committer.email`, or its `user.email`, and
  `/shiplog:today` says how many commits were left out. A cherry-pick you made
  of someone else's commit still counts. A commit of your own made with
  another address, for example before you changed `user.email`, is left out
  too, and counts again once the checkout's address matches. Without an
  address in the checkout, every commit counts, as before.

## 1.6.4

More fixes from the review of 1.6.2.

- Fixed: a command killed while it took over an old lock no longer blocks
  every later change to the settings, the queue or the notes. Since 1.5.0 they
  failed until a folder was removed by hand.
- Fixed: a commit made after `git checkout --detach main` or
  `git switch --detach main` is no longer dropped by `/shiplog:watch` and
  `/shiplog:today`. It was judged against `main`, found not on it, and left
  out.
- Fixed: when posting and queueing both failed, the entries you reviewed were
  lost with the next day's cleanup. They are now kept, with secrets hidden, in
  `unqueued-<run>.json` in the plugin's data folder until you ask Claude to
  queue them.
- Fixed: when creating the first Work Log failed, Claude queued entries you
  had only picked as drafts. It now asks before it queues, and shows the text
  again when formatting changed it.
- Fixed: project names that differ only in the spaces inside them, such as
  `A  B` and `A B`, are two projects, as on the page. A standup for one no
  longer includes the other's work, and a rebuild no longer merges their
  entries.

## 1.6.3

Fixes from a review of 1.6.2.

- Fixed: an update of the Work Log page and a standup no longer bring back the
  earlier text of a corrected entry when its title holds something redaction
  hides, or when the correction has a project name over 80 characters or a
  padded ID.
- Fixed: secrets in a quoted `Authorization` header, in a flag at the start of
  a text, in `--user=name:password` and behind a quote that never closes are
  now hidden. So are secrets in JSON with escaped quotes and in a list of
  command arguments, such as `["--password", "…"]`.
- Fixed: a standup for one project no longer prints your prompts or Claude's
  closing notes. What was said after a `/shiplog:today` in the same folder
  could name another project. Open work is named by its ticket, branch and
  commits.
- Fixed: when a different version of a published entry is still queued, a
  standup now shows the published entry and says that another version is
  queued. It used to show the queued text, which could be wording a later post
  had withdrawn. A correction you queue is in the standup once it is posted.
- Corrected: the 1.6.0 notes said that `/shiplog:watch` can skip the final
  question before a post if you tell Claude not to ask again. That was wrong.
  Claude asks it for every post. The README said the same and is fixed.

## 1.6.2

- Fixed: a branch whose remote branch was deleted, as after a merge, gave the
  warning `Some Git reads failed. Commit coverage is incomplete.`, and its work
  was marked `cannot-tell`. It now counts as pushed when another remote branch
  holds the work, and as committed otherwise.
- Changed: after `/shiplog:watch stop`, Claude also says that Claude Code goes
  on listing the idle monitor as running until the session is closed, and that
  this does not mean the watch is on.

## 1.6.1

- Fixed: creating your first Work Log could fail with `only files this session
  is allowed to read can be attached`. The artifact tool refuses files in the
  plugin's own folder, where the page template is. The template is now copied
  to a new folder in Claude's scratchpad and published from there, as page
  updates already were. This applies to `/shiplog:today` and `/shiplog:watch`.
  Entries approved before the failure could be queued and were not lost.

## 1.6.0

New: `/shiplog:watch`, a pilot. And one fix for 1.5.0 to 1.5.3.

- `/shiplog:watch` watches the checkout your session works in. A few seconds
  after you commit there, from Claude, a terminal or an editor, Claude asks in
  the session whether the task is finished, and drafts its Work Log entry if it
  is. `/shiplog:watch stop` ends it, and so does closing the session.
- Once you have seen the draft, you choose: post it now, queue it on this
  machine, or leave it to `/shiplog:today`. A post takes the same steps as in
  `/shiplog:today`, and Claude asks for a final yes to the exact text, the
  destination and who can see it. If you tell Claude not to ask again, it can
  skip that last question.
- When you commit again that day for a task that is already logged, Claude
  asks whether to update its entry. The page shows the new version. The earlier
  line stays in the page's HTML until you let Claude rebuild the page, which
  it offers.
- After "still working on it", your next commit for the task asks again.
- Only commits you made are reported, on any branch of the checkout: not a
  branch switch, a pull, a merge, a rebase or a reset. Commits made before you
  start the watch are ignored, and commits in quick succession are reported
  once. The README names the cases that give no report.
- The watch is the plugin's first background process: a monitor that Claude
  Code runs outside its sandbox, with your permissions, until the session
  ends. The plugin's manifest declares it under `experimental.monitors`. While
  the watch is on, the monitor runs `git rev-parse` in that checkout every two
  seconds, and reads the local git history when `HEAD` has changed. The line it
  prints holds nothing of a commit. The other three commands start no process.
  See "What the plugin runs" in the README, and PRIVACY.md for the files the
  watch keeps.
- It needs an interactive session (not `-p`) of a Claude Code version that
  runs plugin monitors, started in a folder of the checkout. It was tested on
  Claude Code 2.1.347 and 2.1.348. When the monitor does not answer, the
  command says that the watch is not on.
- Unless your permission mode or your permission rules allow it, Claude Code
  asks you before the command of each report, and again for the commands, files
  and artifact tools of a post.
- The watch belongs to the checkout, not to one session. A stop reaches it
  after `/clear`, and stops it in every window on that checkout. If two windows
  watch one checkout, the first to report a change gets the alert.
- The reports, the commands and what Claude says about them are left out of
  work summaries and session time. Your own answers, and the artifact tools of a
  post, are still counted.
- Fixed: a command that read a file of the data folder, such as the queue
  (`pending.jsonl`), at the moment another shiplog command replaced that
  file could stop with `pending.jsonl could not be read (expected a
  user-owned plain file with one name)`. It reads the file again now.

## 1.5.3

Fixed, from a real page upgrade on 1.5.2.

- Updating an older Work Log page no longer fails its check after
  publishing when the artifact server keeps the page inside a document of
  its own. The server does this for a page that had a base style: it serves
  a short document that sets that style, with the published page inside it.
  `--same-page` stopped with "The published template or rendering code
  differs", although the page inside was the page that was built, and the
  run queued its entries. It now takes that document, exactly as the server
  writes it, around the whole built page with nothing else added, as the
  same page (`fullPage: true`), and says so with `serverWrapper: true`. Any
  other difference still fails the check.
- `--doc migration` tells Claude to mention that document to the user and to
  leave it in place: removing it with `edit_version`, as the server's
  publish answer suggests, would publish the page a second time.

## 1.5.2

Fixed, from the first real run of 1.5.1.

- `/shiplog:today` gets its further instructions (`settings`, `drafting`,
  `migration`, `page-settings`) from the script, with `--doc <name>`, and no
  longer opens those files itself. Opening a file of the plugin asked for
  permission each time, and stopped a run that cannot ask. The command is
  one of the script's own, which the skills pre-approve.
- Those instructions come with the plugin's folder and its data folder
  written into their commands. Claude Code fills in `${CLAUDE_PLUGIN_ROOT}`
  and `${CLAUDE_PLUGIN_DATA}` in `SKILL.md` only, so the files held the bare
  names, which a shell does not know.
- To be exact about 1.5.1: Claude Code keeps a skill's pre-approval for the
  turn that starts the skill. After your next message, such as the yes to a
  draft, the script's commands ask again unless your own settings allow them.

## 1.5.1

Fixed, from a review of 1.5.0.

- The address the artifact tool gives, `https://claude.ai/artifact/<id>`, is
  accepted and kept in that form. 1.5.0 took only the form with `/code/`,
  read a saved address of the other form as damaged settings, and then could
  not post, run a standup or save a setting.
- One saved setting that cannot be used no longer voids the others. It is
  reported, kept in the file as it is, and replaced by saving that setting
  again. A command stops only when it needs that setting.
- A standup covers approved work that is still queued and newer than the
  page's last day. It was left out.
- The page read back after publishing can be copied over this run's earlier
  copy. A repeated publish request, and a second snapshot of other data in
  one run, stop with a plain reason, not a raw `EEXIST`.
- A lock left by a run that has ended is taken over after a second, not
  after 30 seconds. A lock of a process this account may not check says to remove
  `.lock`.
- Two commands in one call, such as `--queue-clear --format-pending`, are
  refused. The second one was left out in silence.
- Redaction hides a bare AWS secret key that holds `/`, and Slack `xapp-`
  and `xoxe-` tokens.
- The skills pre-approve the plugin's own script with `allowed-tools`, so
  that its commands do not ask each time. This covers every command of the
  script, those that clear the queue or notes included. Publishing still asks.
- The icon is at the plugin's root, not in `.claude-plugin/`.

## 1.5.0

- Template 13 keeps project identities separate and preserves clipboard scope when settings change.
- Review the formatted entries, destination and sharing before posting. Verify the entire downloaded page after upgrades.
- Page through queued work and standups, reconcile corrections, and check recent branch activity.
- Validate settings, transfers and private files. Report cleanup and Git failures.
- Test the installed plugin and browser interactions alongside the digest.

## 1.4.0

From the first update of a real Work Log to template 12. No change to the
script or the page template.

- A page update downloads the whole page with Claude's artifact tool and
  copies the file into the plugin's data folder unchanged, with a one-line
  Node.js command, so that no line is retyped. Claude deletes the download
  at once. Copying the data block by hand is left for when the tool cannot
  download.
- `/shiplog:standup` downloads the page in the same way. In Claude Code, the
  downloaded page is not read into the conversation: only the page's
  settings are, so a standup for one project no longer brings every
  project's entries into it.
- The rebuilt page is published from a folder of the run in Claude's
  scratchpad, which is deleted after, also when publishing fails. The
  artifact tool did not send a file from the plugin's data folder. The page
  is never retyped into the tool.
- Before a page update, Claude names the line it asks you to read out: the
  one beside the title "Work Log" (below it on a phone) that begins with the
  number of entries.
- PRIVACY.md says that a whole copy of the page lies in the data folder
  during an update or a standup, and for a moment in Claude's scratch folder.
  The README's limits say that each rebuild of the page reads the whole page,
  about 80 KB, into the conversation.

## 1.3.0

- Page template 12. `/shiplog:today` offers the update on your next post.
- The page shows a check value beside its entry count, such as
  `check 231-3fa9c012`: the number of lines it holds and a sum over their
  text. Before a page update is published, Claude asks you to read it out
  and compares it with the value of its copy of the page. A copy that lost
  or changed any line, such as a correction posted in an earlier run, gives
  another value, and the update is not made. The first update, from template
  11, is checked by the number of entries only, since that page shows no
  value.

Fixed, from a review of 1.2.5:

- A settings, queue or notes file that cannot be read stops the command with
  the file's name. It is no longer taken for an empty file and replaced.
- `--queue-clear` with `--queue-entries` leaves the queue as it was when the
  new entries are refused.
- A command that was paused while another took over the data folder stops
  before it writes, and no longer removes the other command's lock.
- On Windows, a command that saves the queue, the settings or the notes no
  longer fails when another shiplog command is reading that file at the same
  moment.
- `/shiplog:standup <project>` takes the project by its exact name, as the
  page shows it, capitals and spaces included: `Acme` and `ACME`, or two
  names that differ only in their spaces, can each be asked for. A name that
  differs only in capitals or spaces is taken when it can mean one project.
  When it can mean more than one, Claude asks which, and shows each name with
  its spaces.
- Two project names that differ only in characters that cannot be seen are
  not picked between. The standup asks, and says that one must be renamed in
  the Work Log's Settings.
- A page update checks that its copy of the page holds every line posted in
  the same run, and compares the published page with the page that was
  built, line by line. When the entry count cannot be compared with the live
  page, the update is not made.
- After a page update, a published page that lost its marker line, holds it
  twice, or holds lines below it is no longer verified as the page that was
  built. The update stops and says so. Before, the next run refused to post.
- A page update is no longer stopped by a line in a hand-edited page whose
  field is not text or a number. Such a line is kept as a note, as before
  1.2.5, and is not counted in `shownEntries`, as the page does not show it.

Docs:

- The README's limits say that two entries of one day with no ticket are
  taken for one when redaction leaves them with the same title.
- The README's limits say what is left when a command is paused for more
  than 30 seconds while it holds the lock.

## 1.2.5

Fixed, from the same review as 1.2.4:

- On Windows, two commands at once no longer make one of them stop with
  "could not be locked: EPERM". A lock file that cannot be read no longer
  makes a command run without end.
- `/shiplog:note` refuses a draft that is a link to another file, as every
  other command does. Before, a hard link in the data folder was read, and
  the text of the file it named was saved as a note.
- When `/shiplog:today` updates an older Work Log page, the lines it took
  out, redacted or shortened are named by date, ticket and title. Before,
  only line numbers of a copy that was deleted at the end of the update were
  given.
- When `/shiplog:today` updates an older Work Log page, it asks how many
  entries the page shows at its top and does not publish when the copy it
  made holds fewer. Before, its check could not notice a copy that had lost
  lines.
- A page update no longer undoes a correction written into the page by hand
  with a space after the date or without a title: it reads such a line as
  the page shows it. The standup does too.
- A ticket id with half of an emoji in it no longer leaves the Work Log page
  empty: the page gives that ticket no link, and the plugin no longer posts
  such an id. A page already published keeps its old code until it is
  updated for another reason.
- `--clear-notes` needs the ids of the notes that were shown. It used to
  clear a whole day without them, which could remove a note saved in
  another window meanwhile.
- `/shiplog:today` keeps a queued duplicate until you have had the chance to
  post it anyway, skips tidying the queue when there is nothing to drop,
  says when damaged queue lines were set aside, and no longer queues an
  entry you declined after redaction.
- `/shiplog:standup` shows the warnings of the day's digest, and names the
  work it could not check against git (git missing, a removed worktree),
  instead of leaving it out silently.
- A project name saved in the page's settings with two spaces in it is
  found by `/shiplog:standup`. Before, it showed on the page but the standup
  said it did not know it.
- The clean-up of working files left by an earlier version removes files of
  their old plain names (such as `page-old.html`) only in the plugin's own
  data folder, not in a folder given by hand with `--data-dir`.
- The README and the privacy policy now say what the plugin does in a few
  places where they said more: a standup for one project reads every
  project's sessions and prints only that project's; what redaction does not
  catch; what `--inspect` prints; which refused note drafts are left on
  disk; and the two files that keep damaged lines unredacted.

Changed, with nothing different in what the plugin does:

- A repository's name is worked out in one place, and three imports the
  split into modules left unused are gone. New checks make sure the script
  loads no network code and runs only read-only git commands.

## 1.2.4

`main` carried the number 1.2.3 after that release was tagged, while the
changes below were added. This release raises it, so that
`claude plugin update` installs them for everyone, including those who
installed from `main` in between.

Fixed, from a review of the whole plugin:

- `/shiplog:today` now queues the approved entries whenever it stops before
  they are posted and verified. Before, when the page had no data block, the
  marker line was missing or there twice, or a page update failed its check,
  the run stopped and the entries stayed in a working file of the run. Since
  1.2.3 such a file is deleted when it is more than a day old, so the entries
  were gone after a day; 1.2.3 said that entries that could not be posted
  are in the queue, and in these cases they were not. This is a change to
  the instructions of the command. The script is as it was. A run that ends
  with no chance to queue, such as a window closed in the middle of the
  post, still leaves the entries in the working file only.
- Redaction now hides a password in an address with no user name, such as
  `redis://:password@host`. Before, such an address reached the digest, the
  notes, the standup and the page as it was. Queued entries and notes are
  redacted again when they are read. A page keeps text that was already
  posted until it is rebuilt, and earlier versions of the artifact may keep
  it after that: change a password that was posted.

Changed, with nothing different in what the plugin does:

- The script is now an entry file, `scripts/digest.mjs`, and 16 modules in
  `scripts/lib/`. The code was moved, not rewritten: the commands, what they
  print and the files they read and write are the same.
  `git diff v1.2.3..v1.2.4` is large for that reason.

## 1.2.3

`main` carried the number 1.2.2 while these fixes were added, and 1.2.2 was
never tagged. This release raises it, so that `claude plugin update` installs
it for everyone, including those who updated from `main` in between.

Fixed, from a security audit:

- `/shiplog:today` no longer changes who can read a page's settings. Since
  1.2.0, on a Work Log whose database already had rules of its own, the next
  post put in the rule "everyone the page is shared with reads
  `config/settings`, the owner writes", and you were told afterwards. Any
  rule that kept the settings (tracker addresses, project names) from
  viewers was overridden that way: one for `config/settings` itself, and
  equally one for `config` or for the whole database. Now only the write
  level is changed, to the owner, when others could write; the read level
  stays as it was, and you are told what changed. The rules are worked out
  by the script, not by Claude, and rules it does not understand are left
  alone.

  **If your Work Log kept its settings from viewers before 1.2.0 or 1.2.1
  posted to it, they can read them now, and this release cannot put that
  back.** Nothing records what the rules were. Look at the page's database
  rules for a rule on `config/settings` with `read: view` and `write: owner`
  that you did not write, and set the read level you want.

- Queued entries and saved notes are redacted again every time they are
  read. Until now redaction ran only when an entry was queued or a note was
  saved: an entry queued by 1.2.0 or earlier was never redacted, a note kept
  the rules of the day it was saved, and both were shown and posted as they
  were stored. `[redacted]` in an older entry or note means today's rules hid
  something there; you can word it again.
- `/shiplog:today` shows queued entries in full (title, problem, fix and
  why) before you approve them. It showed the date, ticket, project and title
  only, so the rest was posted unseen.
- A note has the same id when it is saved and when it is listed. The two
  differed when the cut at 500 characters landed after a space. A note of
  several lines is now joined into one line
  before it is redacted, as it is when it is read back: text on the line
  after a passphrase label is hidden with it, and `/shiplog:note` tells you
  when redaction changed a note.

  What this does not do: the files in the plugin's data folder keep the text
  as it was saved until the next command that rewrites them (queueing,
  posting or dropping an entry, clearing notes), and entries already on a
  published page are not changed.

- What follows a passphrase label is hidden to the end of the line,
  whatever its first word is. `passphrase: my dog barks at night`,
  `SSH_PASSPHRASE=my dog barks`, `passphrase: 12 angry men` and
  `passphrase: it's raining again` were shown in full: redaction looked at
  the first word only, took a word of up to three letters, a number or a
  word such as "no" for an ordinary value, and then left the rest of the
  phrase as well. A full stop, a comma, a quote or a bracket no longer ends
  the phrase, because it can be part of one: `passphrase: no, way home
  tonight` is hidden whole. `:=` and `=>` count as `=`. One trivial word
  standing alone is kept, as in `passphrase: none`; `passphrase == x`, a
  comparison, is left alone.

  The cost: ordinary words after the label on that line are hidden too. In
  a note or in a text of an entry, which is one line, that is everything
  after the label. You are shown the entry or note when redaction changed
  it and can word it again.

- A note and a standup name their working files per run, so that two Claude
  windows do not use the same ones. `/shiplog:note` wrote every note to `note-draft.txt` first, and
  `/shiplog:standup` kept the page, its settings and the project you asked
  for in `standup-page.html`, `standup-aliases.json` and
  `standup-project.txt`. Two windows running at the same moment could read
  each other's file: a note could be saved under the other window's
  repository, and a standup could be written for the other window's project.
  Each run now asks the script for an id (`--run-id`) and names its files
  with it, as in `note-draft-<run>.txt`. The script refuses the old names,
  a name with no id or with an id of another shape, and a standup whose
  three files are not of the same run. A run deletes only its own files.

  A run that is killed leaves its files behind, and a note's draft holds the
  text before redaction. So every command now deletes working files of
  these four kinds, under the new names and the old ones, that are more than
  a day old. Nothing else in the data folder is deleted.

  What this does not do: that a run asks for its id and uses it is an
  instruction to Claude. The script checks the shape of a name and that a
  standup's files are of one run, not that the id is one it gave out. A
  window opened before this update keeps the old file names until it is
  closed.

- `/shiplog:today` names its working files the same way. The copy of the
  page and the rebuilt page were `page-old.html` and `page-new.html` for
  every run, so two windows updating the page at the same moment could
  rebuild or publish each other's copy. The approved entries, the list of
  posted queue entries and the page's declaration carried six characters
  that Claude picked, which two windows can pick alike. They are now
  `approved-<run>.json`, `queue-done-<run>.json`, `declaration-<run>.json`,
  `page-old-<run>.html` and `page-new-<run>.html`, with the id from
  `--run-id`. `--format-entries`, `--queue-entries`, `--queue-drop`,
  `--settings-rule`, `--rebuild-page` and `--out` refuse any other name, and
  a page is rebuilt only into the file of its own run. A refused name
  changes nothing: no setting is saved and the queue is not cleared.

  Working files of these kinds that a killed run left behind are deleted
  when they are more than a day old, under the new names and the old ones.
  That includes approved entries: nothing reads a leftover, and entries that
  could not be posted are kept in the queue, which is not touched.

- A corrected entry no longer leaves its earlier wording in the page. A
  correction was posted as one more line: the page showed the later line,
  and the earlier one stayed in the page's HTML, where everyone the page is
  shared with could read it. After a corrected version is posted,
  `/shiplog:today` now offers to rebuild the page, and the rebuild leaves out
  every earlier line of an entry that was posted again (the same date and
  ticket; for an issue number such as `#12` the same repository too; with no
  ticket the same title). The page is then read back and checked with the
  same command. An update of an older page does the same.

  **If you ever corrected an entry, the earlier wording is still in your
  page until it is rebuilt once.** Ask Claude to "remove earlier versions
  from my Work Log", or correct any entry. Two things this cannot do:
  earlier versions of the artifact are kept by Claude, not by the plugin,
  and may still hold the text; and a credential that was on the page has to
  be changed, whatever the page shows now. Only an earlier line of the same
  entry is removed. An entry that is not a correction of another one is
  never removed.
- Entries already on the page are redacted when the page is rebuilt, and
  when `/shiplog:standup` reads them. A line posted by 1.2.0 or earlier was
  never redacted. The rebuild reports the lines it changed. A line that could
  not be read is kept in the page as a note, as before, and its text is
  redacted too: when something in it is hidden, the note keeps the redacted
  text with its JSON escapes written out, and otherwise the line as it was.
  A line longer than 4,000 characters is cut there. The ticket
  id and the repository name of an entry are not redacted, here as when an
  entry is posted: entries are matched by them. Two entries with
  no ticket whose titles differ only by a secret have the same title once it
  is hidden, so the earlier one is left out as an earlier line; the rebuild
  reports that line too.
- `/shiplog:standup <project>` no longer reads other projects' sessions and
  notes. It used to read every project's sessions, notes, queued entries and
  warnings, and then leave the others out: by then they were already in the
  conversation. Now the standup's first command writes the project's
  repositories to a working file of the run, and the script prints only their
  sessions, commits outside sessions, notes and warnings (`--repos-file`). A
  warning that names another folder is counted, not shown. The page's entries
  and settings are still read whole, as before, so other projects' posted
  entries still reach the conversation.
- A day's summary keeps only the git operations a session ran, such as
  `git commit`, `git push` or `gh pr create`. It used to keep the first 160
  characters of the whole shell command, so a folder (`cd ~/clients/...`), a
  commit message or other text before or after the operation could reach the
  conversation. A push written after the first 160 characters of a long
  command was missed; it now counts.
- A note, a standup or an end-of-day run no longer writes its first file in
  a data folder that other accounts on the machine can open. The command that
  gives a run its id made the plugin's folder private but never checked that
  it worked, and left a folder outside `~/.claude/plugins/data/` as it was.
  Now it checks the folder on macOS and Linux and, when another account could
  open it, stops without an id and says to run `chmod 700` on it. A data
  folder set up by hand that others can open now gets this error.

## 1.2.1

Fixed, from a security review:

- Redaction now hides a passphrase written in lower case: `passphrase: ...`,
  `"passphrase": "..."` and the `--passphrase` flag. Before, only
  `SSH_PASSPHRASE=...` and the like were hidden. A passphrase of several
  words is hidden to the end of the phrase.
- A page with opening `<script` tags that never close no longer makes
  `/shiplog:standup` or a page update hang: the data block is found with a
  plain search. Such a page is refused in under a second.
- An entry you approved passes through redaction once more before it is
  posted or queued: its title, problem, fix and why. Claude writes entries
  with the whole session in view, so a secret could reach one without ever
  being in the digest. When redaction changes an entry, `/shiplog:today`
  shows you the new wording and waits for a yes. The project and the ticket
  are never changed. Entries queued by an earlier version stay as approved.
- Redaction also hides the value after `credentials` and after names in
  capitals that end in `_KEY`, such as `ENCRYPTION_KEY=...`, when the value
  is at least 8 characters with a digit in it, or very long. This applies everywhere redaction runs:
  prompts, notes, commands and commit subjects too.
- Redaction is repeated until nothing changes, so a text that is redacted
  twice comes out the same. Punctuation right after a hidden value can go
  with it: `= [redacted];` becomes `= [redacted]`.
- `git diff-tree` is run with `--no-textconv`. git does not run a
  repository's text-conversion program for this command as it is, so this is
  a second safeguard, not a fix for something that could happen.
- `/shiplog:today` passes only `today`, `yesterday` or a date as `YYYY-MM-DD`
  to the script. For anything else it asks which day is meant.
- The README and the script's header name `diff-tree` among the read-only git
  commands the script runs.

Tests added, with no change to what the plugin does:

- A repository whose config names a program for git to run is now tested for
  every way the script guards against: as a file watcher (`core.fsmonitor`),
  to check a signature (`gpg.program`), to compare a change (`diff.external`)
  and to turn a file into text (`textconv`). The program never runs.
- A folder inside a checkout that is only laid out like a repository is not
  read as one, and a mailmap that never ends does not stall the run.
- Each test first shows, with git run plainly, that the config does run the
  program on that machine, and is skipped where it cannot.

## 1.2.0

- The Work Log page has a Settings button, for its owner only, with three
  settings:
  - **Ticket links.** Give the letters ticket ids start with and the address of
    your tracker, such as `https://acme.atlassian.net/browse/{ticket}`, and
    each `ACME-7244` on the page opens that ticket. Issue numbers such as
    `#12` are linked per repository, because `#12` is a different issue in
    each. Only `https://` addresses with `{ticket}` after the host are
    accepted. No API key is asked for or stored: the link opens in your
    browser, where you are already signed in to the tracker.
  - **Project names.** Show several repositories, such as a front end and its
    API, as one project in the filter, the charts and "Copy as text". The
    entries keep their repository, so `#12` in each stays two entries.
  - **Date format.** The page's own, US, or your browser's.
- The settings are kept in the artifact's own database, not in the page, so
  posting entries and updating the page never touch them. Everyone the page is
  shared with sees them; only the owner can change them.
- The page remembers the range and the figure you last picked, in your
  browser, for you only.
- `/shiplog:standup <project>` uses the page's project names: a name that
  stands for several repositories covers the entries, queued entries, open
  work and notes of all of them. A project whose only work is still queued is
  no longer reported as unknown.
- `/shiplog:today` turns the settings on for a page that is up to date (new
  pages, and older pages once you agree to update them), by declaring the
  artifact's database. A page that uses its database gets no automatic preview
  picture; you can set one from the Share menu.
- Page template 11. `/shiplog:today` offers the update on your next post.

Fixed before the release, from an audit and a code review:

- Saving settings writes only the keys you changed. Two tabs no longer erase
  each other's edits, and the first save never replaces settings another tab
  saved first.
- The settings form applies the page's limits (100 ticket links, 200 issue
  links, 200 project names) and shows every saved name, including names for
  repositories with no entries left.
- If the page stops getting settings updates, it hides the Settings button
  instead of saving on stale data. A refused save no longer says you are not
  the owner.
- US dates keep their comma in week labels ("Week of Dec 3, 2026"). Screen
  readers get correct ticket-link row labels after a row is removed.
- `/shiplog:standup` accepts any project name, such as `Research & Design`: it
  reads the name from a file instead of the command line. It says once when
  the page's project names cannot be read.
- `/shiplog:today` turns settings on only for up-to-date pages, declares only
  the database, and tightens an existing rule on `config/settings` to
  owner-only writes if it is looser. PRIVACY.md says what the settings touch.

## 1.1.2

From a second independent audit, of 1.1.1.

- The settings, the queue and the notes are changed under a lock, so two runs
  at the same moment can no longer lose one run's change. Before, two runs
  queueing entries at once could both report success and keep only one entry.
  A run that cannot get the lock within three seconds stops and says so,
  having changed nothing.
- An amended commit counts as a rewrite only of the commit it replaced. Before,
  a branch reset onto a commit that had been amended, and was written in the
  same second as the commit reset away, was credited with that commit.
- `/shiplog:today` reads the queued entries once, before you review them, and
  posts exactly those. Before, it read the queue again after your yes, so an
  entry another window queued in between could be posted unseen.
- PRIVACY.md says the data folder is made private when the first command runs.

## 1.1.1

From a full review after 1.1.0.

- The plugin's data folder is made readable by your user account only. Files
  Claude writes there during a run, such as a note's draft before redaction and
  the approved entries, were readable by other accounts on the same computer
  while they existed.
- `/shiplog:today` always combines work on one ticket in two repositories into
  one entry, such as a front end and a service found through `repoRoots`. The
  page keeps one entry per ticket and day, so a second entry replaced the first.
- `/shiplog:standup` lists unpushed work in repositories found outside
  sessions, such as those under `repoRoots`, under "Today" too.
- PRIVACY.md no longer says the data is always removed on uninstall.

## 1.1.0

- New setting `repoRoots`: folders to look in for commits made outside
  sessions. Each folder, when it is a repository, and every repository directly
  inside it are looked at, up to 60, with a warning when there are more. Before,
  only repositories that had been a session's folder in the last 30 days were
  looked at, so commits in a repository that a session changed without being
  started in it, such as a backend service changed from a front end session,
  never reached the draft. Set it with `--set 'repoRoots=~/code'`; paths must
  be full or start with `~`, and must exist.
- Found repositories are named as everywhere else and looked at once each,
  however many settings or sessions point at them. Commits a session's entry
  already lists are not offered again.

## 1.0.1

Fixes from an independent audit of 1.0.0. Every fix in the script or the page
has a test, and each test was checked to fail without its fix.

- Work done through another plugin's slash command right after a shiplog
  command is counted again. Before, it was hidden until the next typed prompt.
- A shiplog command run just before midnight no longer turns its reply just
  after midnight into work, and work asked for before midnight still counts.
- A commit reset away is no longer replaced by an unrelated commit written in
  the same second. Only a commit with the same subject, the same change, or
  git's record of an amend or a rebase counts as its rewrite.
- In a repository without reflogs, only commits whose author address is
  exactly yours are counted. Before, an address that contained yours matched.
- Two commits with the same subject are counted as two.
- A project name longer than 80 characters is the same in the digest, on the
  page and in a standup.
- Session files with numeric timestamps are read from their first line.
- Notes have ids, and `/shiplog:today` clears the notes it showed by id
  (`--clear-notes DAY --ids ...`). A note written meanwhile, or a repeated
  clear, can no longer remove a note nobody saw. `--seen` is refused.
- A note saved after a torn last line in the notes file can be read.
- The draft of a refused note (the 31st of a day) is deleted.
- `--queue-drop` removes only the queued entries a run posted, exactly as they
  were shown, so an entry queued by another run in the meantime is kept.
- Each `/shiplog:today` run writes its approved entries to a file of its own.
- `/shiplog:standup` for one project lists only that project's queued entries,
  and reads the whole data block when a project or `since` is given, so a
  project whose last work is older than the last 150 lines is found.
- An old page is checked for its version before its marker. The instruction to
  migrate a page with no data block, which no version made, is gone.
- A file in the data folder that has a second name on disk is refused.
- The page's data logic is tested without a browser: corrections, the same
  issue number in two repositories, and Copy as text with filters.
- PRIVACY.md says which session files are read when you log a past day, what a
  note reads, and when uninstalling keeps the data folder. The README lists
  three new limits.

## 1.0.0

The first versioned release.

- `/shiplog:today` drafts one Work Log entry per finished ticket from the day's
  Claude Code sessions, git history and notes, and posts the entries you
  approve. Work counts as finished only when it has commits on this machine.
- `/shiplog:note` records work that leaves no commit.
- `/shiplog:standup` writes a standup update from the Work Log, for the days
  since your last standup (`days mon wed fri`) or from a date (`since`).
- Projects are named after the repository's name on GitHub or GitLab.
- The Work Log page (template 10): one screen with a grid of daily activity,
  the log as a table whose rows open for detail, and totals beside it, in light
  and dark.
- Files the script reads or writes for Claude must be directly in the plugin's
  data folder. Its settings, queue and notes are readable by your user only.
- Redaction also hides a token-like value written in a sentence, such as "the
  password is hunter22".
