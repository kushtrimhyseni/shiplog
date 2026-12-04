# Changelog

Each release raises the `version` in `.claude-plugin/plugin.json` and is tagged
`v<version>` in git. `claude plugin update` installs a new release only when
that version changes, so you can read what changed here, and in the code
(`git diff v<old>..v<new>`), before you update.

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
