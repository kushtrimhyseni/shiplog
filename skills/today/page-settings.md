### Page settings

The page keeps its settings (ticket links, project names, date format) in its
own database, not in the HTML, so posts and updates never touch them. The
page can use that database only when the artifact declares it.

Do this last in this step, after the queue and the notes are tidied, and only
when this run created the page, updated it, or made a verified post to it,
and the page's `worklog-template` number now equals the bundled one. Leave
an older page alone until it is updated: one from before template 11 has no
Settings button.

1. Read the artifact's declaration with the `read_declaration` tool of the
   claude-artifacts server. If the tool is listed but not loaded, load it
   first.
2. If it declares `db`, the page already has rules for who may read and
   write `config/settings`, the document the settings are kept in. Never work
   those rules out yourself, and never change who may read the settings: a
   stricter rule is the owner's choice. The script decides. Save the
   `capabilities` that `read_declaration` returned, unchanged and as JSON,
   with your file-writing tool to
   `${CLAUDE_PLUGIN_DATA}/declaration-<run>.json`, with the `<run>` of this
   run (get it as "This run's id" says, if this run has none yet). Copy it
   exactly:
   never retype or reword a path or a level. Then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --settings-rule "${CLAUDE_PLUGIN_DATA}/declaration-<run>.json"
   ```

   Delete `declaration-<run>.json` when this step is over, whatever the
   answer. Then act on `action`, and skip steps 3 and 4:

   - `none`: change nothing and say nothing.
   - `tighten`: others than the owner could change the settings. Declare with
     `declare_capabilities` as in step 3, but with `capabilities` unchanged
     except that `db.rules` is the `rules` the script printed, exactly. Then
     read the declaration again, save it and run the command again: it must
     answer `none`, with the same `was.read` as the first answer. If it does
     not, say so and stop this step: never declare a second time. Tell the
     user once, in one line, who could change the settings before
     (`was.write`), that only the owner can now, and that who can read them
     (`was.read`) is unchanged. When `was.read` is not `view`, add that
     people the page is shared with below that level see the page with its
     default names and links.
   - `unknown`: change nothing. Say once that the page's settings rules were
     left as they are, and give the `reason`.

   If the command fails or prints no `action`, change nothing either, and
   say once that the page's settings rules could not be checked. Never work
   the rules out by hand in its place, and never declare without its answer.
3. Otherwise declare it with `declare_capabilities`, passing:
   - `base_version`: the `version` that `read_declaration` returned;
   - `shared_live`: its `read` value, unless that is `owner`, and
     `artifact_title` too when it is `public`;
   - `capabilities`: every capability the page already declares, unchanged,
     plus this one:

     ```json
     { "db": { "rules": [ { "path": "", "read": "view", "write": "owner" } ] } }
     ```

     With these rules everyone the page is shared with can read the
     settings, and only the owner can change them. Declare nothing else: the
     page needs no other capability.
4. Tell the user once, in one line, that the page's Settings button is now
   on: it sets links to the ticket tracker, project names and the date
   format, and the settings stay with the page. Add that a page using its
   database gets no automatic preview picture, and that one can be set from
   the Share menu.

If this session has no `read_declaration` or `declare_capabilities` tool,
report that settings tools are unavailable. The page works without settings. If declaring is
tried and refused or fails, say once that settings could not be turned on and
that the next run will try again. Never publish the page yourself to add the
declaration, and never let this step hold back a post or its tidying.
