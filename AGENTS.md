# Daymark Organiser

The prepared build version is `0.3.0-beta.2`. Package metadata supplies the version in the sidebar BETA tooltip.

## Architecture

- React 19, TypeScript 6, Vite 8, date-fns, lucide-react and vanilla CSS. GitHub Pages serves the Vite build under /Daymark-organiser/.
- src/main.tsx mounts the app. src/App.tsx selects views using OrganiserProvider state. Views live in src/views and shared controls in src/components. Consumers import the context hook from src/context/useOrganiser.ts. src/index.css defines the global styling and responsive rules.
- src/context/OrganiserContext.tsx owns workspace actions. src/services/db.ts opens DailyOrganiserDB v3 through idb. Task and settings records are keyed by id. Keep upgrades compatible with existing data. src/types/index.ts defines persisted models.
- src/utils/timerCoordinator.ts owns task timer transitions, timer fields, and atomic task lifecycle writes. src/utils/timerUtils.ts handles timestamp math and segment identity. Use task patches against current persisted records for ordinary writes.

## Timer invariants

- Duration estimates are minutes. Finalized task sessions and tracked aggregates are stored separately. At most one timer lives under active_task_timer in IndexedDB settings.
- Mutations use a readwrite transaction spanning tasks and settings. Web Locks serialize coordinator actions when available. The fallback mutex is per tab, with IndexedDB still serializing overlapping transactions.
- localStorage carries distinct invalidation signals. Read active state and tasks from one IndexedDB snapshot and discard superseded reads. Focus refresh helps recover missed signals.
- Start and resume generate segment IDs. Legacy segments derive an ID from the original task and start time. Stale controls validate the captured task and timer identity within the transaction.
- Reset snapshots history and closes a running segment at the reset time. Undo restores missing history by ID and consumes the matching reset marker. A restart preserves its newer sessions and active state. Another reset supersedes the marker. Completed or archived tasks can recover historical time. Recurrence cleanup only removes untouched successors with explicit lineage. A deleted task cannot be recreated by timer undo. Undo never restarts a timer.

## Workspace backup and recovery

- src/services/db.ts owns consistent reads and atomic replacement. Import validates through src/services/workspaceBackup.ts. Missing legacy collections become empty. Only first launch and full reset use sample records.
- One readwrite transaction covers the workspace collections, user settings, active timer, generation, and recovery snapshot. Replacement clears only workspace collections, replaces user preferences, removes the active timer, and preserves other settings metadata and the rolling five snapshots. Restore keeps its source in the rotation.
- Export and manual snapshots include a copy of elapsed work through the capture time without changing the live timer. Replacement preserves elapsed outgoing work in its pre-replacement snapshot, starts with no active timer, and keeps incoming history independent.
- Persist a new workspace generation on every replacement. Check the captured generation inside each write transaction. After commit, notify other tabs to reread IndexedDB. Rehydrate all collections and remount stale editors on generation change. Focus refresh recovers missed notices.
- Backups use the existing JSON shape. Runtime timer state and reset undo markers are not carried into the incoming workspace. Validate records, duplicate IDs, and timer sessions before replacing data.

## Focus Mode and Pomodoro

- src/utils/focusWorkflow.ts defines the workflow and 25-minute work and five-minute break presets. IndexedDB stores the selection, phase, deadline or paused remainder, workflow revision, and associated task timer identity at settings.focus_workflow. The coordinator updates this record in the same transaction as any associated timer change.
- Work explicitly adopts an already running timer for the selected task or starts or resumes its timer through the coordinator. Standalone phases leave task timers alone. Stop, reset, and preset changes settle only the associated segment and keep recorded history.
- Task timer pause and resume also pause and resume their associated Focus workflow. A stop or different segment ends the affected Focus session. Completion, archival, or deletion clears the task selection without picking a replacement.
- Expiry validates the associated task and segment in the transaction and finalizes only through the persisted deadline. Work opens a ready break, and break opens ready work. Phases and task completion require explicit user actions. The provider reconciles on the deadline, startup, and foreground return. Browser suspension can delay reconciliation without adding tracked time beyond the work deadline.
- Workspace replacement clears Focus workflow state and its active timer. Backups carry only task data, including elapsed work capped at the stored deadline when applicable. Workspace generation and workflow revision reject stale actions across tabs.

## Development

- Prioritize data integrity, correctness, maintainability, accessibility, performance, then new features. Keep changes small, use existing conventions, and add regression tests for meaningful fixes.
- Run npm test, npm run lint, npm run build, git diff --check, and git status. Use Node 24 for the current test command. Browser QA must use isolated data and report actual coverage.
- Phases 10.2.1, 10.2.2, and 10.3 cover timer persistence, workspace recovery, and Focus integration. Phase 10.4 covers final browser and release QA.
- GitHub Pages CI uses Node 24 and runs tests, lint, and build before uploading the production bundle. Verify the /Daymark-organiser/ base path in the local preview.
- Phase 10.4.1 verified the native Settings download and exact-file reimport, two-tab Focus expiry with and without Web Locks, reset undo against concurrent restarts, same-task stale controls, and expired deadline recovery with and without a replacement segment. Missed-notification recovery was exercised using a synthetic focus event in the browser. Actual tab foregrounding remains unverified.
- The 1,000-task production preview completed export and reimport. Editor and Settings checks passed at 320, 360, 768, and 1440 pixels after the narrow-layout fixes.
- Phase 10.4.1 final closure passed the supported core interactions in the production preview. Project and category deletion kept associated tasks and timer history, recurring completion generated a successor, reopening retained the tracked successor, and task undo and onboarding dismissal persisted after reload. Project and goal detail editing and template application have no user-facing controls and remain outside the frozen beta scope.
- Committing, tagging, pushing, publishing, and production deployment require explicit authorization. Browser automation could not foreground the stale test tab. Actual tab switching remains a non-blocking manual check, with production focus and visibility handlers inspected and synthetic recovery already verified. Comprehensive screen-reader and custom-theme contrast checks, physical device sleep, long-session profiling, and exhaustive browser and OS coverage remain non-blocking beta limitations.
- Preserve user changes. Obtain explicit authorization before staging, committing, pushing, tagging, releasing, or using destructive Git operations.

## Phase 11.1 task scheduling and Overview

- Task editor creation supports no due date, a specific date, daily recurrence and custom recurrence. Due time and estimates are optional. Quick Tasks shows unscheduled records. The sidebar BETA tooltip reads the version from package metadata.
- New calendar-driven recurrence uses the existing task store, coordinator transactions and local dates. Completion-driven records retain their behavior until opted in. Reconciliation runs on startup, foreground return, local date change, and workspace replacement. It batches large gaps, keeps historical timer data, and marks untouched missed occurrences as skipped when the policy calls for it. Keep leaves missed rows available independently. Existing explicit successor links prevent duplicate generation when opting in.
- Categories are optional. Category deletion clears task, note and template references in a single generation-checked transaction. The task coordinator validates category assignments before writing, including on generated occurrences. Overview priority preferences merge per widget and are included in backup and recovery.
- The initial Phase 11.1 changes used the existing schema. Phase 11.1.1 added schema v3 and explicit recurrence editing scopes.
- Phase 11.1 was checked in a disposable localhost production preview. Native checks covered task creation, both missed-date policies, shared recurrence rows after two-tab reload, category creation and management, timer history surviving an edit, widget filter persistence, keyboard focus, and the editor at 320, 360, 390, 768 and 1440 pixels. Simultaneous occurrence creation was exercised separately by the automated transaction harness.

## Phase 11.1.1 recurring series

- IndexedDB v3 adds independent series and occurrence slot stores. Series rules and defaults are effective-dated in local calendar dates. A slot key is the series ID and nominal date. Moving an occurrence changes its displayed date while preserving its slot and task ID. Task occurrences own completion, timer history and subtasks. Explicit per-occurrence edits are protected during reconciliation.
- Calendar generation shares the timer coordinator transaction, checks the workspace generation, and commits slot bindings, task rows and cursors together. Catch-up uses a global budget of 128 calendar steps per transaction. Keep materializes missed tasks, and Skip records ranges and archives untouched materialized misses. Deleted slots keep tombstones. Monthly dates clamp to the last day of the target month and return to the original anchor day in longer months.
- Occurrence-only is the editor default. Future edits take effect at the selected nominal slot, preserving earlier and protected records. Ending stops generation after that slot. Delete and undo use a slot operation token. Active or paused timer tasks and Focus selections are protected from automatic removal. The existing completion-driven path remains for unconverted tasks. Explicit editing can adopt clear forward successor links without title-based migration.
- Upgrade creates both stores atomically and converts Phase 11.1 data without replacing existing task IDs. Ambiguous links stay independent. Preferences are initialized for empty old databases without seeding them. If an older connection blocks the upgrade, the loading screen asks the user to close other Daymark tabs. Backup, import, snapshots and restore include both stores and validate their references before replacing the workspace.
- Native disposable preview checks covered a blocked v2 fixture upgrade, tracked-time preservation, exact export and reimport, both missed policies, scoped editing, deleting and undoing an occurrence, ending a series, starting task-linked Focus, and two-tab reload. Competing generation and injected rollback were tested in the automated transaction harness. Full theme, assistive technology, and real-world clock transition matrices remain unverified.

## Phase 11.1.2 integration audit

- Future edits preserve the monthly anchor when the cadence is unchanged. Historical skipped ranges apply only to dates matched by the saved rule. Archive-only catch-up continues in bounded batches, and completed subtasks protect legacy occurrences even when their edit timestamp is unchanged.
- Backup import rejects slots predating their series definition and repeated deletion tokens. A migrated duplicate can be edited on its own, but series changes must start from the occurrence that owns the nominal slot. Stale task editors reject overlapping field edits, and reschedule undo checks that its original change is still current.
- Native localhost checks covered a blocked representative v2 connection, migration of recurring and unscheduled tasks and related workspace preferences, two-tab stale series editing with a live timer, exact backup download and reimport, reset and snapshot restore, task and category creation, category rename and unlinking, keyboard version and scope controls, all six requested widths, and editor smoke checks across the built-in themes and one custom theme. The synthetic v2 fixture used an old open IndexedDB connection. The older deployed bundle was not used. Concurrent generation and rollback were checked in automated transactions. Actual missed-notification recovery, a native Web Locks-off race, live clock transitions, full screen-reader use and comprehensive theme contrast remain unverified.

## v0.3.0-beta.2 release preparation

- Phases 11.1, 11.1.1 and 11.1.2 are complete and approved. Package, lockfile, README, issue template, and changelog were updated for the prerelease. Publication awaits explicit approval.
- Preserve the nominal occurrence slot when rescheduling, retain deletion tombstones, and use generation-checked transactions for series and workspace writes. Keep task IDs and protected timer, Focus, and subtask data intact.
- The release changelog records the remaining beta limitations, including fixture-only native v2 migration coverage, native Web Locks-off recurrence and foreground recovery gaps, clock transitions, accessibility, resource profiling, and browser and OS coverage.
- Phase 11.2 is the next development milestone.
