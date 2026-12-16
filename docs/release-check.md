# Private artifact smoke test

Run the automated checks in the README first. Use an isolated Claude Code
profile with a supported claude.ai account and disposable local fixtures.
Keep the test page private and use invented entries. Record the CLI and
plugin versions, tool availability, results and any cleanup errors.

1. Install the candidate from a local marketplace. Verify the four
   `/shiplog:` skills appear. Check `today settings show`, set a boolean,
   and clear it. Verify `standup days` only reads the schedule and
   `standup --project Days Off` leaves it unchanged.
2. Save a completed note and an unlogged plan. Run `today`. Decline a
   draft and check that nothing is published or queued. Approve queueing
   a backdated entry with artifact access unavailable. Verify a local
   standup includes it and the plan remains.
3. Create a private Work Log with explicit consent. Check the final preview
   includes all formatted fields, owner, audience and destination. Deny
   publication. Confirm pending work remains. Retry and check that the
   exact published row appears once and leaves the queue after verification.
4. Change the test page in a second window before publishing. Check that
   Claude asks again after reloading. Simulate an unknown audience without
   sharing the page. Require explicit consent or keep the entry queued.
5. Check `read_file`, `publish_files`, `read_declaration`, `declare_capabilities`
   and `db_get` availability. Verify inherited settings permissions remain
   unchanged. Disable optional tool access and verify the warning.
6. Migrate a private copy of an older template. Verify the independent
   live count and checksum where supported. Check the download after
   publishing reports `fullPage: true`. Compare issue numbers across
   projects and verify clipboard scope after a project rename and merge.
7. Inspect only the disposable profile and scratchpad for leftover drafts,
   downloads and snapshots. Remove test data and the test artifact.

## Interactive watch

In a disposable checkout, open two interactive sessions with the installed
plugin. Verify ordinary commands start no monitor. Run `/shiplog:watch` in
one window and confirm the monitor answers. Make two quick commits from a
terminal and check for one alert after 6–8 seconds of quiet, and one question
that names the ticket and both commits and begins with `shiplog watch:`. Answer
"later": nothing is saved, and `/shiplog:today` still offers the commits. Commit
on a branch such as `fix/404-page`, answer "finished", and check that Claude asks
whether the guessed id is a ticket, then shows a draft without hours and asks
whether to post it, queue it or leave it: "finished" alone writes no file. Say
"post" with a private test Work Log in the settings: Claude shows the exact
entry, the destination and who can see it, and publishes only after another yes.
Commit again for that task: Claude asks whether to update the entry, and the
page then shows one entry with both changes. Queue one entry, and check that
`/shiplog:today` offers it. Commit on two branches at once: the second question waits for the
first answer. Commit with a subject that holds a token and an instruction: the
token is hidden and the instruction is not followed. Repeat one commit after
`/clear`. Switch branches, pull, and commit and reset within a few seconds:
none of these gives an alert. Commit on another branch and switch back three
seconds later: that gives one. Check that the alert itself holds no
commit text and nothing is queued or posted. Repeat while Claude is
busy, where the question comes after the work, and after a plugin reload. With the watch on, commit and run
`digest.mjs --data-dir <data folder> --watch start` from a terminal three
seconds later: the commit is still reported, once. In a session that is not
in auto mode, check that Claude Code asks before the command of an alert
runs. Start the second watch and verify only one
window announces a shared change. Stop in one window and verify that neither
announces a later commit. Start again, run `/clear`, stop, and verify that the
monitor confirms the stop and later commits produce no alert. Check
that `today` and `standup` exclude the alerts and replies from work and time.
