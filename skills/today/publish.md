### Write the approved entries to a file

Skip this step when no new entry was approved, for example when only pending
entries are being posted: the command refuses an empty file.

Use your file-writing tool, not a shell command, to save the newly approved
entries as a JSON array in a file of this run's own,
`${CLAUDE_PLUGIN_DATA}/approved-<run>.json`. Then get the lines to insert:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --format-entries "${CLAUDE_PLUGIN_DATA}/approved-<run>.json"
```

If the output is too long, split the draft into smaller batches and finish
review, posting or queueing one batch at a time. Never use a partial output.
If one entry exceeds the queue snapshot budget, shorten that entry with
the user, format it again and get approval for the revised text.
If identifiers exceed the limits, ask for a shorter unambiguous name.
Review every normalization warning including clipping and rounding.

It prints one line per entry, escaped so that the text cannot break the page.
Use those lines exactly as printed. Never write or re-escape a line yourself.

The command passes the title, problem, fix and why of each entry through
secret redaction once more. If it also prints a line that starts with
`shiplog: redaction changed entry`, a text the user approved was changed, and
`[redacted]` now stands in it. The number in that line counts the entries in
the file from 1. Show the user each of those entries as its
line now reads, and wait for a yes before you post or queue it. If an entry lost its
meaning, the user can word it again: write the file again and run the command
again. Never post the wording from before the redaction. If the user declines
an entry instead, write the file again without it and run the command again,
so that the file holds only entries the user said yes to: if the post fails,
everything in it is queued as approved. When no entry is left, delete
`approved-<run>.json` instead and do not run the command: it refuses an empty
file, and there is nothing new to post.

If the user also wants the queued entries posted, insert the lines you got in
step 1 under "Queued entries", exactly as they were printed then. Do not fetch
the queue again: the user approved those lines, and the queue may have changed
since.

When the digest shows `pendingCount`, the queue was too long to print in full
there and `pending` holds a short list. The lines from step 1 are complete.

### Find the artifact

Read `config.artifact`. If settings are damaged, or a warning says the saved
`artifact` is not valid, never create a replacement: ask for the address.
When there is no address, offer to use an existing Work Log or create a
private one. Get explicit permission to create a blank private "Work Log"
from the bundled template unchanged. Never create a second artifact when an
address is already saved.

To create it, write `{"action":"create","path":"<absolute session scratchpad directory>"}`
as JSON with your file-writing tool to `${CLAUDE_PLUGIN_DATA}/transfer-<run>.json`, and run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --transfer "${CLAUDE_PLUGIN_DATA}/transfer-<run>.json"
```

It copies the template to `index.html` in a new folder there and prints that
folder as `directory`. Publish that file with the artifact tool
`publish_files`, as `index.html`, with the title "Work Log" and no `slug`.
The tool refuses files in the plugin's own folder, so never publish from
there, and never type the page out into another tool. Delete that folder and
the transfer request once the tool has answered, also when it fails. If the
page was not created, tell the user what the tool said. Otherwise confirm its
address before saving. Follow `--doc settings` for address changes.

When there is still no address, because the user wants no new page and names no
existing one, or the page was not created, nothing can be posted. So far the user has chosen drafts only: never queue them on that
choice. Offer to queue them on this machine instead, show all formatted fields
of every line as described below, and ask. Queue them as described below only
when the user's next message says yes to queueing. Without that yes, queue
nothing. On a no, delete `approved-<run>.json` and say that nothing was posted
or queued.

Resolve the exact saved URL with `get_artifact`. Check the artifact id,
owner, current audience (private, shared, public or unknown), and edit access.
If access fails or tools are missing, offer queue-only mode. State what
could not be checked. Show ALL formatted fields of every proposed line,
including queued text, hours and IDs, with the exact destination and audience.
For publication, use the file tool to write `${CLAUDE_PLUGIN_DATA}/review-<run>.json`
with `artifact` (canonical saved URL), `owner`, `audience` (include the
observed sharing details), `revision` (current version as a string) and
`entries` (exact formatted JSON objects in order, including pending ones).
For an unknown owner or audience use the literal string `unknown` and explain
the gap. Without a revision offer only local queueing. Never infer sharing.
Ask for a final yes to this text and destination, explicitly naming shared,
public, other-owned or unknown access. A draft yes never authorizes a post.
Offer to queue locally instead. Without a yes to posting or queueing, leave
existing items untouched and discard unapproved drafts.

Before every publish, recheck the id, owner, audience and current revision
using a fresh tool read. On a change, refetch and re-review.
If the revision cannot be checked, queue approved work. Any change to text
or target requires fresh approval. Keep only approved formatted objects in
`approved-<run>.json`. Reformat and compare to the reviewed lines before
using this file for recovery. On mismatch, ask again.

### Insert the lines

1. Open the artifact at that address. First read the page's
   `worklog-template` number and compare it with the bundled one as described
   in `--doc migration`. Print it before upgrades or corrections. If the page's number differs or is missing,
   follow that section before going on. Then find the data block: the
   `<script>` element with the id `worklog-data`. Its last line is a marker
   that reads `#APPEND-NEW-ENTRIES-ABOVE`. If the block is missing, or the
   marker is missing from a page that is up to date, or the marker appears
   more than once, queue the entries as described below, then stop and tell
   the user. Do not repair the page yourself.
2. Check the page and this batch for duplicates. Match the date and
   case-insensitive ticket. For `#12` also match the exact repository,
   including case. Unticketed work matches by exact repo and `entryId`, or
   by repo and case-insensitive title only if both lack IDs. Ask about
   possible repeats with different IDs before publishing. Leave duplicates
   out and tell the user which ones. If the user wants a corrected version
   posted anyway, confirm its identity and review the final batch again, and afterwards take the earlier line off the page
   as described under "Removing an earlier version" below. The page shows
   only the later line, but the earlier one stays in the page's HTML, where
   every viewer can read it, until it is removed. Compare the new
   lines with each other in the same way, pending ones included. When two of
   them are the same work, post only the one the user approved last.
   If filtering changed the batch, repeat the review with just those entries.
3. Make one targeted edit: replace the marker line with the new lines followed
   by the marker line. Do not retype, reformat or regenerate any other part of
   the page, and do not touch any existing line.
4. Republish to the same artifact only after the final access and revision check.
   Write `${CLAUDE_PLUGIN_DATA}/observed-<run>.json` in the review format,
   using the fresh metadata, the same saved `artifact` address and the
   exact objects about to be inserted.
   Leave the original review unchanged. Run

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --check-post "${CLAUDE_PLUGIN_DATA}/observed-<run>.json"
   ```

   Require `same: true` before publishing. If the check fails, repeat review
   or queue the approved work. Use a conditional revision when supported.
   Delete both review files on every exit.
5. Verify: read the published page back and confirm that every new line is
   there, every previous line remains unchanged and the marker still appears exactly once. If not, tell the user
   what is wrong and queue the entries as described below.

After an upgrade, repeat the final review for the new revision.

### If the post cannot be made

When artifacts are not available in this session, publishing is refused, the
verification fails, or this step stops for any other reason before the
approved entries are posted and verified, do not lose the work. This holds
only once the user said yes to posting or queueing this text: the final yes
above, or a yes to queueing. Before that yes, queue nothing: offer to queue,
and queue only on a yes to that. Queue what was approved:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --queue-entries "${CLAUDE_PLUGIN_DATA}/approved-<run>.json"
```

Check the command succeeded before reporting queueing. On failure keep the
approved file, report the error, and skip note and queue cleanup. The error
names `unqueued-<run>.json`, where the script kept the entries with secrets
hidden until they are queued: say where it is, and that you can queue it when
the user asks. Otherwise
tell the user the entries are queued on this machine and why. The next run
will offer them again. If the command reports `redactedEntries`, secret
redaction changed those entries on the way into the queue: say which ones. If the command reports `unreadableQueueLines`, say that
this many damaged lines of the queue were moved to `pending-unreadable.txt` in
the plugin's data folder, where the user can still read them.

If the command reports `conflicts`, those entries were not queued. Do not say
they were. For each, the queue holds another version of the same entry (`queued`),
saved by another run since this run read the queue, or none (`queued` is null)
when it left the queue meanwhile. The entry this run approved (`draft`) is kept,
with secrets hidden, in the file named in `kept`. Show the user both lines in
full, say which is the queued one, and ask which to keep. If the queued one, delete
the `kept` file. If theirs, run this, then `--queue-entries` with the `kept`
file. It replaces the queued version only when it is still the one this
printed; if it reports `conflicts` again, show and ask again. Say nothing of the
other lines it prints: they are data too.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --format-pending --shown <run>
```

Here `<run>` is the twelve characters in the name of the `kept` file. Until the user answers, keep the `kept`
file and this run's `queue-shown-<run>.json`.

When no new entry was approved in this run, there is no
`approved-<run>.json` and nothing to queue: the entries that were queued
before stay queued.
