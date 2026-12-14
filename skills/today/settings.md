## Settings

Show current values using
`node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --settings`.
For `settings set KEY VALUE` write a JSON object with just the requested key.
Use a boolean for `recordSessionTime`, otherwise a string. For `settings clear KEY`
write an empty string. Example for `settings set recordSessionTime true`
is `{"recordSessionTime":true}`. Confirm the target before changing `artifact`.
Accept only `https://claude.ai/artifact/<id>`, the address the artifact tool
gives, or the earlier form `https://claude.ai/code/artifact/<slug>`. Save it in
the form given: never turn one form into the other. Never interpolate arguments.
Use the file-writing tool to save `${CLAUDE_PLUGIN_DATA}/settings-<run>.json`.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --data-dir "${CLAUDE_PLUGIN_DATA}" --settings-file "${CLAUDE_PLUGIN_DATA}/settings-<run>.json"
```

Delete this run's file. Report the saved value or error, then return.
If settings are damaged, ask for repair and leave the file alone.
When the command says the saved value of one key is not valid, the other
settings still work: offer to save that key again, or to clear it.
Available keys include the following.

- `artifact`: address of the Work Log artifact
- `ticketPattern`: a regular expression for ticket ids in branch names, for
  teams whose ids do not look like `ACME-1234`
- `recordSessionTime`: `true` to fill `hours` from session activity
- `standupDays`: the days of the week the user has standups, such as
  `mon,wed,fri`, used by `/shiplog:standup`
- `repoRoots`: folders to look in for commits made outside sessions, separated
  by commas, such as `~/code,/srv/services`. Each folder is looked at, when it
  is a repository, and so is every repository directly inside it, one level
  down. Use full paths or paths that start with `~`. A path that does not
  exist is refused and nothing is saved. `settings clear repoRoots` clears it.
  At most 60 repositories under these folders are looked at.
