# Private artifact smoke test

Run the automated checks in the README first. Use an isolated Claude Code
profile with a supported claude.ai account and disposable local fixtures.
Keep the test page private and use invented entries. Record the CLI and
plugin versions, tool availability, results and any cleanup errors.

1. Install the candidate from a local marketplace. Verify the three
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
