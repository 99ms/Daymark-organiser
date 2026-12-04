# Daymark Organiser

The prepared build version is `0.3.0-beta.1`. Package metadata supplies the sidebar version label.

## Architecture

- React 19, TypeScript 6, Vite 8, date-fns, lucide-react and vanilla CSS. GitHub Pages serves the Vite build under /Daymark-organiser/.
- src/main.tsx mounts the app. src/App.tsx selects views using OrganiserProvider state. Views live in src/views and shared controls in src/components. Consumers import the context hook from src/context/useOrganiser.ts. src/index.css defines the global styling and responsive rules.
- src/context/OrganiserContext.tsx owns workspace actions. src/services/db.ts opens DailyOrganiserDB v2 through idb. Task and settings records are keyed by id. Keep upgrades compatible with existing data. src/types/index.ts defines persisted models.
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
- v0.3.0-beta.1 release preparation is approved. Committing, tagging, pushing, publishing, and production deployment require explicit authorization. Browser automation could not foreground the stale test tab. Actual tab switching remains a non-blocking manual check, with production focus and visibility handlers inspected and synthetic recovery already verified. Comprehensive screen-reader and custom-theme contrast checks, physical device sleep, long-session profiling, and exhaustive browser and OS coverage remain non-blocking beta limitations.
- Preserve user changes. Obtain explicit authorization before staging, committing, pushing, tagging, releasing, or using destructive Git operations.
