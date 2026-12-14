## 2. Decide what was finished

A conversation about a ticket is not a finished ticket. Go by `evidence`:

| `evidence` | Meaning | What to do |
| :-- | :-- | :-- |
| `committed-and-pushed` | Commits were made on this branch today and the branch is fully pushed | Draft an entry |
| `committed` | Commits were made on this branch today | Draft an entry |
| `no-commits` | Nothing was committed on this branch today | Do not draft. List it as not logged |
| `not-a-repository` | The folder is not a git repository | Do not draft. List it as not logged |
| `git-unavailable`, `folder-missing`, `cannot-tell`, `git-checks-skipped` | The commits could not be checked | Do not draft. Say why, and ask the user whether it was finished |

`git.commits` holds commits made on that branch on this machine that day, taken
from git's own local history. A commit that was later squashed, reworded or
rebased is listed as the commit the branch holds now. `git.commitScope` says how they were found:

- `branch-history`: from the branch's own history. The normal case.
- `checkout-history` or `checkout-history-branch-deleted`: worked out from
  which branch was checked out when each commit was made. For a deleted
  branch, only commits that some branch still holds are listed: work deleted
  with its branch is not finished work.
- `moved-from-another-branch`: the commits were made while another branch was
  checked out and now belong to this one. Say so next to the entry.
- `unique-to-branch`: no local history was available, so these are the user's
  commits that day that no other branch has. Say so next to the entry.

Commits the user made on another machine are not listed. Commits made on this
machine outside these branches are in `otherCommits`. If a group has a `note`,
pass it on to the user.

Several groups can share one ticket with a project key, such as `ACME-7244`
in a front end and a back end repository. Combine those into one entry. Do not
combine issue numbers such as `#12` across repositories: each repository
numbers its own issues, so they are different work.

### Commits made outside sessions

`otherCommits` lists work the user committed that day with no Claude Code
session on that branch: by hand, in an editor, or in a repository they did not
open in Claude Code that day. The script looks in the repositories that had a
session in the last 30 days, and in the repositories under the folders of the
`repoRoots` setting: each such folder, when it is a repository, and every
repository directly inside it. A repository that a session changed without
being started in it, such as a backend service committed to from a session
started in the front end, is never a session's folder, so it is found only
through `repoRoots`. If the user says work in such a repository is missing,
offer to set `repoRoots` to the folder that holds their repositories. Each
item has `repo`, `path`, `branch`, `ticket`,
`evidence` and `commits`. `branch` is null when no branch was checked
out, and `branchExists` is false when the branch has since been deleted.

Never draft these on your own. If `otherCommits` is not empty, ask this first,
once, listing each item with its repository, branch and commit subjects: which
of these should be logged? From here on, treat the items the user picks as
finished work, alongside the finished groups.

There is no conversation behind these commits, so the commit subjects are all
you know. Take the `title` and `fix` from them, and ask the user for the
`problem` and the `why` in the question described in step 4. A ticket such as
`ACME-7` is one entry a day, whatever repositories its work is in: the page
keeps one entry per ticket and day, and a second would replace the first. So
when an item shares such a ticket with a finished group or another picked
item, as when one ticket was worked on in a front end and in a service, fold
it into that entry: name the repository with most of the work as `repo`, put
both changes in `fix`, and say that you combined them. An issue number such as
`#12` belongs to its repository, so the same number in two repositories is two
entries.

When `otherCommits` holds text lines instead of items, the day was too large
to print them: the lines name the repository, the branch and the number of
commits, and nothing else. Show the lines and say that these commits cannot be
drafted from this run. If the user wants one logged, ask them to describe the
work and treat it as an entry they added. Do the same for the finished groups
named in `omittedGroups`. Do not run git yourself to fill the gap.

### Notes

`userNotes` holds what the user noted during the day with `/shiplog:note`:
work that often leaves no commit, such as a call, a review, a deploy or an
investigation. Each note has `time`, `text` and `repo`, the project of the
folder it was written in, or null. A note is the user's own account of their
work, so it counts as done without a commit, but only for what it says was
done. A note that only plans work ("look into the cache tomorrow") is not
logged: show it and let the user decide.

- A note that names the ticket of a finished group or of a picked
  `otherCommits` item, or is plainly about the same work, goes into that
  entry. Use it for the `problem`, `fix` or `why` where it fits.
- Every other completed note becomes an entry of its own. Several notes about the same
  work become one entry.

If `userNotesNote` is present, the note texts were shortened to fit. Read them
in full before drafting:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --list-notes --date <day>
```

If `notesOtherDays` is not empty, tell the user that notes from those days were
never logged, and that `/shiplog:today <date>` offers them. Do not draft them
in this run.

### Tickets

Then ask about tickets once, in a single question that lists every finished
group, every picked `otherCommits` item and every entry drafted from notes
where:

- `ticket` is null (work on `main`, a branch with no id, or a note that names
  none), or
- `ticketGuess` is true: the id was guessed from a branch name such as
  `fix/404-page` and may not be a ticket at all.

Show the guess and let the user confirm, correct or answer "none". In the same
question, ask which project each note entry with a null `repo` belongs to.

## 3. Draft the entries

One entry per finished ticket, or per finished group or note entry when there
is no ticket:

| Field | Content |
| :-- | :-- |
| `date` | the digest's `date` |
| `ticket` | the id, or `""`. Issue numbers are written as `#486` |
| `repo` | the group's `repo`, exactly as printed. When an entry combines several, the one with most of the work |
| `entryId` | Only for unticketed work. Use this run's id followed by `-1`, `-2` etc. Preserve the original id, repo and day for corrections. Leave the id absent for a correction of a legacy row without one. |
| `title` | one short line naming the work |
| `type` | `bug`, `feature`, `refactor`, `chore`, `review` or `other` |
| `problem` | what was wrong, or what was asked for |
| `fix` | what was changed |
| `why` | the root cause, or the reason for this approach |
| `hours` | see below |

The Work Log groups entries into projects by `repo`. The script prints the
name the repository has on GitHub or GitLab, taken from its `origin` remote,
or the folder name when there is no remote. Copy it exactly, so that one
project is never logged under two spellings, and never leave it out for work
that came from a group, an `otherCommits` item or a note. For a note entry,
use the note's `repo`, or the project the user named for it.
If different paths share a name, ask whether they are the same project.
For unrelated repositories agree on distinct stable labels before matching
issues, such as `team-one/api` and `team-two/api`. Never include a remote URL.

Rules:

- Write only what the digest supports. If the problem or the reason is not
  evident from the prompts, Claude's closing notes, the user's notes and the
  commit subjects, leave that field out and tell the user it is missing. Never
  guess a root cause.
- One to three plain sentences per field.
- Write for someone reading this in six months who was not in the session.
  Leave out step labels, internal codes and shorthand from the conversation.
  The ticket id is the only code an entry needs.
- No secrets, credentials, customer names or personal data. The digest is
  redacted on a best-effort basis: check again yourself.
- `hours`: include it only when the user states the time, in this
  conversation or in a note, or when
  `config.recordSessionTime` is true. In that second case use `activeMinutes`
  converted to hours, rounded to the nearest 0.25, leave it out when that
  rounds to 0, and also set `"hoursSource": "session"`. Label it in the draft
  as session time: it measures activity in Claude Code, not time worked.
