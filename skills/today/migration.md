### Older pages

The page carries its template version in
`<meta name="worklog-template" content="N">`. Compare it with the bundled one:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --template-version
```

If the page's number is lower, or the tag is missing, tell the user their Work
Log page is from an older version of the plugin and offer to update it. The
update needs its own yes.

Update before inserting any new entries on a template older than 13.
Legacy pages can hide unrelated work. If the user declines, queue the
approved entries and leave the old page alone. For a newer template than
the bundled version, never downgrade. Queue and ask for a plugin update.

To update:

1. Save a copy of the page as `${CLAUDE_PLUGIN_DATA}/page-old-<run>.html`.
   Download it when you can: call the artifact tool `read_file` with
   `paths: ["index.html"]`. It saves the page as a file and names that file
   in its result, after the words "saved to": use that path, not the
   `artifact://` address. With your file-writing tool write
   `{"action":"rebuild","path":"<absolute download path>"}` as JSON to
   `${CLAUDE_PLUGIN_DATA}/transfer-<run>.json`. Use only the temporary file
   returned by that tool. A repeat replaces this run's own earlier copy.
   Run this, then delete the downloaded file and transfer request with file tools.

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --transfer "${CLAUDE_PLUGIN_DATA}/transfer-<run>.json"
   ```

   If refused, queue unverified work and report the error. Never bypass file checks.
   Never read the downloaded page into the conversation to write it out
   again. When `read_file` is not there, refuses `paths`, or names no saved
   file, copy by hand only after explicit consent to bring all projects
   into the conversation. Otherwise queue the work. For an approved copy, find the page's data block, the `<script>`
   element with the id `worklog-data`, from its opening tag to its closing
   `</script>`. For the rebuild, copy the original `worklog-template` meta tag
   unchanged on a line above that element. Omit the tag only if the original
   has none. The version determines how the original page counts entries.
   Save the result with your file-writing tool to
   `${CLAUDE_PLUGIN_DATA}/page-old-<run>.html`.
   Copy every line of the block exactly: never retype, reword or leave out
   one. Every page this plugin has made has that element. If a page has none,
   it is not a Work Log page the plugin can read: queue any approved entry
   that is not posted and verified yet, as described below, then stop and
   tell the user.
2. Rebuild it on the bundled template:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --rebuild-page "${CLAUDE_PLUGIN_DATA}/page-old-<run>.html" --out "${CLAUDE_PLUGIN_DATA}/page-new-<run>.html"
   ```

   If this run inserted lines into the page before this update, the copy must
   hold them. Save those lines, exactly as they were inserted, as a JSON array
   with your file-writing tool to `${CLAUDE_PLUGIN_DATA}/posted-<run>.json`, and
   add `--posted "${CLAUDE_PLUGIN_DATA}/posted-<run>.json"` to the command. Only
   lines this run inserted and verified go into that file: never one that was
   left out as a duplicate, queued or dropped. The script then refuses a copy
   that does not show each of them for its day and ticket: a copy that lost a
   line posted to correct an entry shows the earlier line, and has the same
   number of entries as the page. If it refuses, save the copy again as in
   step 1 and run the command again, once. If it refuses again, tell the user
   what it said, queue any approved entry that is not posted and verified yet,
   as described below, then stop. With `--posted` it also reports
   `postedLines`, the number of lines it looked for. When this run inserted no
   line, leave `--posted` out.

   It reports `linesIn`, `entries`, `shownEntries`, `pageCheck`, `unreadableLines`, `supersededLines`,
   `redactedLines`, `changedLines`, `lineDetails` and `unreadableNotesKept`. Check that
   `entries` plus the number of unreadable lines plus the number of
   superseded lines equals `linesIn`, and tell the user the numbers. If they
   do not add up, do not publish: queue any approved entry that is not
   posted and verified yet, as described below, then stop. These numbers
   all come from the copy, so they cannot show that the copy lost a line.
   That is what `shownEntries` is for: the number of entries the page shows
   at its top, worked out from the copy by the page's own rules. Ask the user
   what that line of their Work Log reads now, and name its place, since "the
   top line" alone is not clear: the line beside the title "Work Log" (below
   the title on a narrow screen such as a phone) that begins with the number
   of entries, such as "214 entries, the last on … check 231-3fa9c012". Then
   compare. A page whose `worklog-template`
   number is 12 or higher shows a check value there, after the word "check":
   the number of lines in its data block, and a sum over every character of
   them. `pageCheck` is the same value, worked out from the copy. The browser
   works its value out when it loads the page, so when this run inserted
   lines into the page, or the page has been open for a while, ask the user to
   reload the page first. Compare the two check values character by character,
   and the number of entries with `shownEntries`. A page with a lower
   number shows no check value: compare the number of entries alone. The
   number is the one you read from the page's `<meta>` tag when you opened
   it, never `fromVersion` alone.
   If the original had a version tag, check that `fromVersion` matches it.
   If the version or the entry count differs, do not publish. If the check
   values differ, the copy lost or changed a line, such as a correction
   posted in an earlier run, which leaves the number of entries as it was: do
   not publish either. Save the copy again as in step 1 and run the command
   again, once. If they still differ, tell the user both numbers, and both
   check values when the page shows one, queue any approved entry that is not
   posted and verified yet, as described below, then stop.
   When the page's number is 12 or higher and the user sees no check value,
   their browser shows the page as it was before an update: ask them to
   reload it. If there is still none, do not publish, and go on as for a user
   who cannot look at the page.
   If the user cannot look at the page now, do not publish: no other check
   can show that the copy lost a line posted in an earlier run. Say that the
   update was not made because the comparison could not be, and that the next
   run offers it again. When the update was to take an earlier version of an
   entry off the page, say that the earlier line is still in the page's HTML.
   Queue any approved entry that is not posted and verified yet, as described
   below, then stop.
   `supersededLines` lists earlier
   lines of an entry that was posted again with the same date and ticket:
   the page showed only the later line, and the earlier one is left out of
   the new page. `redactedLines` lists entries, and lines kept as notes, in
   which redaction hid text that an earlier version of the plugin had posted
   as it was. Tell the user
   both lists. If a superseded row may be independent work or upgrading
   would expose a previously hidden row, require the owner to resolve it
   before publishing. Otherwise leave the original intact and queue work.
   `changedLines` lists entries that were
   written by hand in a form the page does not store, such as a text longer
   than a field allows: they are carried over shortened. Tell the user which
   lines. `lineDetails` gives the date, ticket and title of each entry in
   these three lists, after redaction: name every line by those, not by its
   number alone, since the copy of the old page is deleted at the end of this
   update. The earlier version of the artifact still shows a shortened entry
   as it was. A line that could not be read is kept in the
   new page as a note, and later updates carry that note over. Tell the user
   about each one so that they can repair or remove it. If it replaced an
   earlier line, the new page shows neither until it is repaired. Other notes on the
   old page are not carried over.
3. Review every change with the user and get approval for the rebuilt
   page. Recheck access and the original revision immediately before publishing.
   Publish `page-new-<run>.html` to the same artifact with the artifact tool
   `publish_files`. Use step 1's `--transfer` command with a new request
   `{"action":"publish","path":"<absolute session scratchpad directory>"}`.
   It creates `shiplog-publish-<run>` there with only `index.html`.
   Publish that file from the returned directory. Delete the folder once
   the tool has answered, also when publishing fails: a new request is
   refused while it is there. Never type
   the page out into `publish_version` or any other tool: a page retyped can
   lose or change a line. If the page cannot be published this way, tell the
   user what the tool said, queue any approved entry that is not posted and
   verified yet, as described below, then stop. Then verify what was
   published: read the page back, save a new copy over
   `page-old-<run>.html` as in step 1, downloaded again when you can and the
   download deleted. For a manual readback at this step save only the data
   block, without the meta tag. Compare it with the page that was built:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --same-page "${CLAUDE_PLUGIN_DATA}/page-old-<run>.html"
   ```

   Require `fullPage: true` for full verification of HTML and template.
   `serverWrapper: true` means the artifact server served the page inside a
   document of its own that sets a base style, as its publish answer may
   say; the page inside is the page that was built. Tell the user, and
   leave that document as it is: do not remove it with `edit_version`, even
   when the publish answer suggests it, since that would publish a second time.
   With `fullPage: false` report only data verification. Queue unverified
   work and defer further posting until a complete download verifies.
   It compares the lines of that data block with those of this run's
   `page-new-<run>.html`, one by one and in order. It also checks that the
   marker line `#APPEND-NEW-ENTRIES-ABOVE` is there once, below every other
   line: without that the next entries could not be posted. It must report
   `same`. If it stops instead, it names the first line that differs, or
   says what is wrong with the marker: tell the user what
   it said, queue any approved entry that is not posted and verified yet, as
   described below, and stop: do not repair the page by hand, and do not
   publish a second time.
   Then delete `page-old-<run>.html`, `page-new-<run>.html` and
   `posted-<run>.json`: they are this run's working files. Only `--transfer` may also use temporary artifact paths.

Never rebuild a page by hand.

### Removing an earlier version

Do this after a corrected version of an entry was posted, and when the user
asks to take earlier versions of entries, or text that should be redacted,
off the page.

1. Tell the user what will happen, and wait for a yes: the page is rebuilt
   from its entries on the bundled template, so a page from an older version
   of the plugin is updated in the same step. If they decline, say that the
   corrected line is posted and that the earlier one is still in the page's
   HTML.
2. Follow "To update" above, steps 1 to 3, with this run's id. Never delete
   or edit a line of the page yourself.
3. Tell the user the result: how many earlier lines were taken out
   (`supersededLines`), and in which lines redaction hid text
   (`redactedLines`). A line that could not be read is kept as a note,
   exactly as it was unless redaction hid something in it. Say which lines,
   and that such a note can still hold text that redaction does not
   recognise.
4. Say once, plainly: earlier versions of the artifact are kept by Claude,
   not by this plugin, and may still hold the old text. If a credential was
   on the page, it has to be changed, whatever the page shows now.

Only an earlier line of the same entry is removed: the same date and ticket,
for `#12` also the exact repository. Unticketed corrections need the same
repository and entryId, or a matching title when both lack IDs. An entry that is not a correction of another is never
removed by the plugin.
