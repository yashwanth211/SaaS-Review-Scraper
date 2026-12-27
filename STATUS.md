# Project handoff

Updated 2026-12-27.

## Repository state

The `feat/company-review-workflow` branch builds on the pending analytics work in PR #10. PR #10 remains pending, and the new branch depends on its read-only analytics contract. CI is pending.

The company workflow refreshes explicitly authorized configured sources before querying stored clean reviews. The offline path remains read-only. The example configuration uses fictional TrustRadius-format records and requires no browser.

## Verification

- All 78 local tests passed, including six new workflow cases. The focused analytics and workflow run passed 11 tests.
- The exact synthetic command ran in an isolated temporary project. The first run returned SUCCESS and inserted three reviews with an average score of 80. Replay skipped all three, retained three reviews and left the checkpoint table empty.
- No live collection was verified. G2 web collection remains on hold.

## Next action

Review and merge PR #10 before merging the dependent workflow branch. Check CI, then obtain permission and an actual matching Capterra or TrustRadius source before verifying live collection. Keep desktop or browser control subject to the explicit permission in AGENTS.md.

Refresh this handoff after a merge or significant verification run.
