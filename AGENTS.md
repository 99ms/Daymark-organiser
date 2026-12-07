# Daymark Organiser

The prepared build version is `0.4.0-beta.2`. Package metadata supplies the version in the sidebar BETA tooltip.

## Architecture

- React 19, TypeScript 6, Vite 8, date-fns, lucide-react and vanilla CSS. GitHub Pages serves the Vite build under /Daymark-organiser/.
- src/main.tsx mounts the app. src/App.tsx selects views using OrganiserProvider state. Views live in src/views and shared controls in src/components. Consumers import the context hook from src/context/useOrganiser.ts. src/index.css defines the global styling and responsive rules.
- src/context/OrganiserContext.tsx owns workspace actions. src/services/db.ts opens DailyOrganiserDB v8 through idb. Task and settings records are keyed by id. Keep upgrades compatible with existing data. Persisted models live in src/types/index.ts, src/types/habits.ts, src/types/routines.ts, and src/types/measuredTime.ts.
- src/utils/timerCoordinator.ts owns shared timer transitions, timer fields, and atomic task lifecycle writes. src/utils/timerUtils.ts handles ownership, timestamps, and segment identity. src/services/measuredTimers.ts settles habit and routine sessions in the caller's transaction. Use task patches against current persisted records for ordinary writes.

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

## Phase 11.2.2 Day View planner

- The List and Timeline share the selected local date. List is the default. The workspace preference survives reload and backup. Timeline supports form-based scheduling, moving and editing blocks, deletion with undo, and an agenda for narrow, crowded, or outside-hours schedules.
- IndexedDB v4 adds an empty timeBlocks store indexed by local date and task ID. Blocks use floating local dates, integer start and exclusive end minutes, a type, optional task link and title override, timestamps and a revision. Duration is derived. Same-day endpoints allow 24:00 only as the end. Clock-gap endpoints are rejected in the editor, repeated local times are disclosed, and imported wall-clock plans stay unchanged across timezones.
- Task, settings and block writes serialize in IndexedDB and check workspace generation. Block edits and undo check the persisted revision. Deleted blocks are hidden and their undo records are excluded from exports and safety snapshots. Replacement clears the entire store. Older backups open with no blocks, and malformed or dangling live links are rejected before replacement.
- Planning does not update task deadlines, estimates, completion or recorded work. Blocks link to individual occurrences and protect them during recurrence cleanup. Explicit task deletion detaches associated blocks atomically as standalone activities with frozen titles. Undo restores only unchanged detachment records from that operation.
- Automated validation passed 87 tests. Disposable production-preview checks covered all block types, task scheduling, List/Timeline persistence, date and time edits, deletion and undo, stale edits across tabs, exact backup reimport, and a blocked synthetic v3-to-v4 upgrade. A browser clock rollover verified recurrence protection. The editor passed width checks at 320, 360, 390, 768, 1024 and 1440 px, keyboard open and close with focus restoration, and Light, Dark, AMOLED and custom theme smoke checks.
- Phase 11.2.3 owns drag, resizing, duplication, working hours, overlaps and workload calculations. Phase 11.2.4 owns timer attribution, planner Focus integration, planned-versus-actual display and the Overview widget. Full assistive-technology and cross-browser coverage remain open.

## Phase 11.2.3 interactive scheduling and workload

- Mouse move and start/end resize handles preview locally at 15-minute snapping. Move preserves duration, and both endpoints stay within the local day. Escape, loss of capture, blur and workspace replacement cancel pending gestures. Touch and keyboard use the same date and time editor without relying on gestures.
- Schedule commits and undo use workspace generation and block revision checks. They only change the planned interval. Duplication preserves source type, task link, title override and notes while allowing new dates and times. It creates a fresh block ID and revision, and leaves task recurrence, estimates, timer and Focus data intact.
- Weekly availability is stored per weekday. A null or missing day is unknown, an empty array is a non-working day, and configured same-day windows may touch but not overlap. Weekday patches merge by day. Timeline visible hours are independent of availability. Preferences survive backup, reset snapshots and restoration without a schema upgrade.
- Intervals use an exclusive end. Planned task and general work sum each duration. Occupied time is the union of all blocks. Remaining capacity is availability minus unique occupied in-hours time. Overbooking is summed in-hours work above availability after unique in-hours break and personal reservations. Overlap and outside-hours totals count each affected minute once and are advisory. Remaining task estimates subtract authoritative tracked work and show upcoming planned allocation separately.
- Automated verification passed 95 tests. Disposable production-preview checks exercised dragging, both endpoints, Escape, undo, reload, a concurrent edit, duplication, split and copied availability, a non-working day, conflict lanes, exact-file backup reimport, six viewport widths, a touch-only editor smoke test, theme smoke tests, and a 1,000-task workspace with 120 overlapping blocks. Dense or very short blocks use the chronological agenda. Full screen-reader, cross-browser and long-session performance coverage remain open.
- Phase 11.2.4 is next and owns block timer attribution, Focus integration from blocks, block-specific planned versus actual time, and the Today's Schedule Overview widget.

## Phase 11.2.4 planner timer attribution

- An active task segment and finalized session may contain one explicit block ID. Finalized work stays on its original task, and old sessions stay unattributed. Starting a block checks the live task, block link, revision, workspace generation and expected timer segment inside the coordinator transaction. Changing the source of an already-running task requires confirmation. Pause and resume carry the same block ID onto their new segments.
- The Timeline tracking panel uses the shared timer and Focus actions. Focus may adopt a matching attributed timer without restarting it. Starting attributed Work over a running segment with a different source requires consent. Work settles through the persisted deadline. Breaks use no task timer, and phase progression and task completion remain manual.
- Moving, resizing or renaming a block leaves attribution and timestamps unchanged. Deleting or relinking the active block settles its existing work and stops the attributed timer atomically, with Focus interruption or expiry handled at the same boundary. Historical block IDs survive deletion and relinking, but totals use both the block ID and the original task ownership. Undo restores eligible task/block links or historical timer sessions without resuming stopped timers. Block duplication and recurring successors inherit no timer sessions.
- Block actual and overtime use raw seconds from attributed segments. Day totals slice elapsed time at local midnight and show mutually exclusive work buckets. An additional block-based total can include work recorded on other dates. Undated legacy aggregates stay available in task totals only. Today’s Schedule is an opt-in Overview widget with an independent display and a Timeline shortcut.
- IndexedDB stays at v4. Export and recovery snapshots retain historical block IDs and capture attributed elapsed work with the existing Focus cap. Invalid attribution and attributed sessions present under multiple tasks reject import before replacement. Replacement clears the active timer and Focus state.
- Automated validation passed 105 tests. Disposable production-preview checks exercised attributed controls, running and paused reload, block switches and confirmation, cross-tab state, controlled Focus deadline and break, overtime, moving and deleting tracked blocks, task deletion undo, recurring successor isolation, widget visibility and sizing, exact backup reimport, six widths and four theme smoke checks. Full assistive-technology, cross-browser and long-session profiling remain open. Phase 11.2.5 is the next milestone.

## Phase 11.2.5 final integration audit

- The planner, availability and workload calculations, linked task timers, Focus integration and optional Today's Schedule widget are complete for Phase 11.2. The v4 upgrade initializes missing preferences on existing v3 databases without seeding workspace tasks.
- Today's Schedule refreshes at the minute boundary and on focus or visibility changes. The Timeline shortcut uses the current local date. The tracking dialog indexes finalized history when its task changes, so live ticks only update elapsed calculations. Planner controls disable transitions and animations for reduced motion.
- Verified migration with the deployed v0.3.0-beta.2 bundle routed into a disposable localhost origin and left open during upgrade. Compared original task IDs, recurrence overrides, timer records, settings, related collections and safety snapshots. A synthetic held-open empty v3 database verified the blocked-upgrade notice and remained empty afterward. The exact migrated export reimported successfully.
- Native preview checks covered planner gestures and undo, availability, attribution and Focus, widget persistence, recurrence isolation, and exact-file export and import. A two-tab browser check disabled Web Locks, suppressed a storage notification, and recovered with a synthetic focus event. Pending resize did not resurrect a block deleted in the second tab.
- A native 1,000-task fixture with 20,000 sessions and 121 blocks opened no readwrite transactions during live ticks or pointer movement and opened one when the drag was released. One local sample measured 669 ms for import and render, 368 ms for export, and 81 ms for reimport. Native smoke checks also covered all existing views, Quick Add hashtag parsing, category creation, priority ordering, subtasks, a keyboard shortcut, reduced motion and persisted Overview widget reordering. Browser checks covered 320 through 1920 px and the built-in themes plus one custom theme.
- Validation passed 106 tests. Full screen-reader, cross-browser and long-session profiling remain open. Foreground recovery was exercised with a synthetic event, and clock transitions used controlled time. Phase 11.3 is the next development milestone.

## Phase 11.3.2 project and manual goal foundation

- Projects keep stable IDs and existing notes. Optional local start and deadline dates, lifecycle status, archival timestamp and revision extend the existing records without a schema upgrade. Archival is independent of lifecycle status. Completing a project leaves its tasks alone. Project totals include archived tasks and exclude skipped occurrences. Archived projects are hidden from the default Projects list and Overview. Existing task assignments remain visible in the task editor.
- Project deletion atomically unlinks tasks, notes, all effective-dated recurrence defaults and template tasks in a generation-checked transaction. Task and note content, occurrence slots, timer history, active timers, Focus and blocks are preserved. The latest delete can be undone while its toast is available. Undo checks the operation token, task and note detachment markers, series versions and template state before restoring links. Note text edits patch the persisted record so an independent text change survives undo.
- Goals remain manual. Optional metadata adds description, local start and deadline dates, lifecycle status, archival timestamp, revision and a manual tracking marker. Long-term goals can be completed and reopened independently of reaching their numerical target. Progress can exceed the target and visual bars stop at 100%. Existing goal periods are fixed after creation. Repeating goals retain their startup rollover rule, which now runs in an authoritative transaction. Archived goals retain their progress while archived.
- Project and goal absolute edits check the current revision. Manual increments serialize against the latest stored count for the captured period. Writes check workspace generation. Committed changes invalidate other tabs, and foreground refresh rehydrates from IndexedDB when a notice is missed. Backup, import, safety snapshots and restoration preserve metadata and legacy manual values. Project undo markers stay local and are cleared on workspace replacement.
- The next milestone is Phase 11.3.3. It owns opt-in associations, derived progress, the new period resolver and frozen summaries. Future retention keeps meaningful detailed closed-period summaries indefinitely by default, without automatic consolidation, empty-period materialization or copies of contributing task and timer history. Optional retention controls belong to a later storage-management milestone.
- Validation passed 111 tests on Node 24, plus lint, build and the Git whitespace check. Five new transaction tests cover lifecycle, atomic rollback and cleanup, undo, concurrent manual progress, stale writes, legacy records, recovery and startup rollover. Disposable Edge production-preview checks covered both editors and lifecycles, two-tab stale changes and combined increments, unchanged timer and planner records after project deletion, native undo, reload and exact-file backup reimport. Keyboard focus and layout checks passed at 320, 360, 390, 768, 1024 and 1440 px. Light, Dark, AMOLED and one custom theme passed editor smoke checks.
- Missed-notice recovery used a synthetic focus event in the browser. Comprehensive screen-reader, custom-theme contrast, physical sleep, long-session and cross-browser checks remain open. Vite reports that the minified main chunk exceeds 500 kB. IndexedDB remains v4 and application metadata remains 0.3.0-beta.2.

## Phase 11.3.3 integrated goal tracking and period history

- Goals remain manual until explicitly configured. Goal records own direct task IDs, project IDs, recurring-series links from a selected nominal slot, and task exclusions. Count each eligible task once across these paths. Exclusions and skipped occurrences take precedence. Rescheduling an occurrence keeps its nominal membership. Directly linked occurrences are protected from automatic recurrence cleanup, including when their goals are archived.
- Task count uses recorded completion timestamps in dated periods. Undated long-term count and percentage can include completed legacy tasks without reliable timestamps. Percentage is long-term only and uses completed divided by eligible, with zero for an empty set. Existing backups may contain timestamps synthesized by earlier builds; their original provenance cannot be recovered. This version provides no fallback completion timestamps.
- Time goals accumulate unique task/session seconds across attributed and unattributed work, clipping at saved period instants. The UI converts seconds to minutes or hours and shows linked running work separately as provisional. Planned time, Focus breaks and aggregate-only historical time are excluded from all goal totals, including undated long-term goals. Aggregate-only history remains visible on the task.
- Periods use half-open local calendar windows. A deadline includes its full date. Each goal retains its resolved timezone, and each period retains its actual boundaries and week start. Workspace week-start changes affect subsequent periods for goals without an override. Startup, foreground refresh and scheduled boundaries reconcile expired periods. Background and portable reconciliation handle up to 128 closures per goal per pass and skip empty gaps. Progress-changing mutations close overdue periods in their own transaction before applying edits. A timer and task mutation uses the same authoritative transaction clock as rollover.
- Closed summaries keep stable identities, boundaries, configuration, achieved value and outcome indefinitely. Percentage summaries include numerator and denominator. History stores aggregates without copying tasks or sessions, skips empty periods, and freezes the legacy manual value at its first elapsed period. Archived goals remain hidden by default. Their underlying calendar and derived totals continue, and manual controls are unavailable while archived.
- Changes to dates, tracking, cadence, target, unit and week start on an active repeating goal are queued until the next boundary. Pending changes can be revised or cancelled. Links recalculate the open period immediately. A long-term measurement change requires confirmation and saves a checkpoint before starting fresh. Extending a closed deadline opens a new period and leaves the earlier result frozen.
- Timer, Focus, task, project and goal writes share the relevant IndexedDB stores with generation checks. A running timer contributes to closure through the earlier of the period boundary and its matching Focus deadline. Finalization contributes only the remainder to the open period. Task deletion removes direct links and exclusions, and undo restores eligible links using an expiring operation marker. Project deletion removes goal links atomically and restores eligible associations on undo. Pending configuration and historical summaries round-trip through backup, safety snapshots and atomic restore. Runtime undo markers stay local.
- Validation passed 121 tests on Node 24, with ten new production-operation regressions. Disposable Edge production-preview checks covered all four methods, links and exclusions, deduplication, reopening and reassignment, pending changes, two-tab increments and rollover, real timer controls and Focus break isolation, deletion, exact backup reimport, reload and existing Overview widgets. Rollover and Focus expiry used the browser's controlled clock. Keyboard and layout checks passed at 320, 360, 390, 768, 1024 and 1440 px. Light, Dark, AMOLED and one custom theme passed smoke checks.
- One disposable local sample with 1,000 tasks, 20,000 recorded sessions and four time goals took about 2.2 seconds to import and render. Provisional timer ticks opened no readwrite transactions. Broad browser and OS coverage, comprehensive screen-reader and contrast testing, physical sleep, actual tab foregrounding and long-session profiling remain open. Vite still reports a main chunk larger than 500 kB. IndexedDB remains v4 and the application version remains 0.3.0-beta.2. Phase 11.3.4 is next.

## Phase 11.3.4 milestones and progress dashboards

- Projects and goals own optional milestone lists in IndexedDB v4. Milestones have stable IDs, titles, optional descriptions and local deadlines, contiguous display order, manual completion, and creation, modification and completion timestamps. Completing a milestone changes neither tasks nor owner lifecycle. Archived owners retain their milestones and expose them read-only until restored.
- Milestone writes use the owner revision and workspace generation, run in the existing IndexedDB stores and publish cross-tab invalidation after commit. Goal completion, reopening, deletion and deletion undo reconcile expired periods before changing progress in the same transaction. Deletion undo is revision-bound and refuses to overwrite an intervening owner change or act on a replacement workspace.
- Completed-milestone goals use the existing period resolver and accept positive whole-number targets. Each current completed milestone contributes one unit if its genuine completion timestamp is in the applicable window. Rollover leaves milestones completed and does not duplicate them. Reopening changes open progress. Tracking changes keep the existing queued or checkpoint semantics. Frozen summaries retain aggregates indefinitely and ignore later milestone edits, deletions and undo.
- Project progress uses current membership and deduplicates tasks, task timer sessions and planned blocks by their stable identities. Task counts, known estimates and planned work include archived eligible tasks and exclude skipped occurrences. Remaining known effort sums positive estimate minus saved tracked time for incomplete estimated tasks. Missing estimates are reported separately. Planned work sums linked task block durations. Actual recorded seconds include attributed and unattributed sessions, and legacy excess tracked time is reported separately as undated. Previously recorded work on a skipped task stays visible in actual history.
- Project effort, milestones and goal associations use expandable sections. Frozen goal history shows 20 results per page, newest first. Active Projects, Personal Goals and Goal Progress reuse their widget IDs and saved preferences. They show compact milestone, progress, method and deadline information. Milestone ordering uses keyboard-accessible move buttons, and narrow project task rows wrap without hiding their controls.
- Backups and safety snapshots include milestone lists through the existing owner records. Import checks IDs within each owner, order, dates, timestamps, completion state, and milestone target and summary values before atomic replacement. Older project and goal backups remain valid without milestone fields.
- Validation passed 127 tests on Node 24, plus lint, build and the Git whitespace check. Production-preview checks used disposable Edge workspaces and controlled time. They covered both owners, milestone editing, keyboard ordering, complete/reopen, delete/undo, archive/restore, two-tab stale editing, goal rollover, frozen history, task timers, planned and recorded totals, exact backup round trip, and Overview visibility, sizing and reload. Editor keyboard focus and layout passed at 320, 360, 390, 768, 1024 and 1440 px, and Light, Dark, AMOLED and one custom theme passed smoke checks.
- One larger disposable fixture used 1,000 tasks, 20,000 timer sessions, 240 milestones and 85 frozen goal periods. Import through the first Overview render took about 1.6 seconds and history rendered up to 20 rows per page. Comprehensive contrast and assistive-technology checks, actual tab foregrounding, broad browser and OS coverage, physical sleep and long-session profiling remain open. Vite reports a 546.18 kB minified main chunk. General bundle optimization and the final integration audit are scoped to Phase 11.3.5.

## Phase 11.3.5 final integration audit

- Phases 11.2 and 11.3 are complete for release preparation. Planner blocks remain linked to individual tasks and owning time stays on the original task. Project and goal milestones are manual and owner-revision checked. Task, timer, project and milestone mutations close overdue goal periods before changing contributors. Meaningful frozen results retain their original boundaries, configuration and totals indefinitely.
- Deferred Day, Projects, Goals, Statistics and Settings behind view-local Suspense and a recoverable error boundary. The sidebar, header, timer and Organiser provider remain mounted. Notes and Archive stay eager because their view code is small. Production-preview checks under /Daymark-organiser/ confirmed on-demand assets, a delayed loading message, no database reopen during navigation, and a return to Overview after deliberately blocking a view chunk.
- Vite's minified entry fell from 546.18 to 420.08 kB and its reported gzip size fell from 147.09 to 117.14 kB. Initial JavaScript including three preloads is 460.30 kB. Total generated JavaScript is 552.47 kB across ten chunks, compared with 546.18 kB in one chunk. The final build has no chunk-size warning. Finalized timer histories and linked estimate totals are memoized. Goal selectors run in Overview and Goals, and running timer ticks reuse cached history.
- Fixed application shortcuts opening another dialog or navigating from an active editor. Fixed narrow Overview overflow by giving widgets one column on mobile while preserving saved desktop widths. Native keyboard, layout, and editor checks passed at 320, 360, 390, 768, 1024, 1440 and 1920 px. Light, Dark, AMOLED and one custom theme passed smoke checks. Modal, timer, planner and Overview checks used isolated browser data.
- Native Edge checks covered project and goal milestone lifecycle, all five goal tracking methods, associations and exclusions, pending configuration, block gestures and undo, availability and conflicts, task-linked timers and Focus, and Overview layout persistence. With Web Locks disabled, two tabs preserved concurrent manual increments, rejected stale associations, closed a goal once, and kept recurrence slots unique and protected. Actual foreground activation could not be established by the automation. Synthetic focus recovered a suppressed notification.
- The published v0.3.0-beta.2 assets ran on an isolated localhost origin for native v3-to-v4 verification. A held connection surfaced the blocked-upgrade notice. The upgrade created an empty indexed timeBlocks store, retained existing records, themes, Overview settings and safety snapshots, and preserved an intentionally empty workspace. An interim v4 workspace also survived unchanged.
- Native Settings verification used the exact downloaded backup for reimport, including running elapsed work, all goal methods, milestone and historical metadata, pending configuration, planner records and custom preferences. A malformed goal association was rejected with the active timer intact. Reset and snapshot restore preserved the expected workspace, and importing replaced obsolete timer state and stale editors.
- Validation passed 131 tests on Node 24, lint, build and Git whitespace checking. Added tests cover independently calculated daily, weekly and monthly timer splits, Focus expiry before closure, project deletion during active block Focus, and pinned month and year boundaries across a timezone change. One local fixture had 1,000 tasks, 20,000 sessions, 230 recurrence slots, 121 daily blocks, 240 milestones and 85 frozen periods. Observed times were 2.09 s for initial import and Overview, 520 ms for populated reload, 372 ms for first Goals navigation, 535 ms for the dense Timeline, 791 ms for export and 1.44 s for exact reimport. There were zero write transactions during measured ordinary ticks and pointer movement.
- Remaining beta limitations include actual foreground activation, comprehensive screen-reader and custom-theme contrast checks, physical device sleep, exhaustive browser and OS coverage, and long-session profiling. Calendar and Focus transitions were checked with controlled time. Version 0.3.0-beta.2 and IndexedDB v4 remain unchanged. Prepare v0.4.0-beta.1 next. Phase 11.4 Habits and Routines is the next feature-development milestone.

## v0.4.0-beta.1 release preparation

- Phases 11.2 and 11.3 are complete and approved. The prepared prerelease uses package version 0.4.0-beta.1 for the sidebar BETA tooltip. IndexedDB stays at schema v4. Preserve the 131-test baseline, the compact badge, and the /Daymark-organiser/ base path.
- The expected starting commit is de15dfedd82fc489b8d9b0f236e4a9581e7bdcd8 on master. Review the full set of tracked and untracked release files before staging. Commit, tag, push, deployment and prerelease publication await explicit authorization. Publish the prerelease after verifying the tagged deployment.
- Time-block links and finalized timer ownership follow individual tasks and occurrences. Keep generation and owner-revision checks inside existing write transactions. Close overdue goal periods before progress-changing writes, and retain meaningful frozen summaries indefinitely. Workspace replacement remains atomic and clears incoming live timer and Focus state.
- The Phase 11.3.5 optimization reduced the version-independent minified entry from 546.18 kB to about 420.08 kB and entry gzip from 147.09 kB to about 117.14 kB. Initial JavaScript including preloads is about 460.30 kB, and total generated JavaScript is about 552.47 kB across ten chunks. The dated changelog records the scope and single-run audit observations.
- Actual foreground recovery after a missed notification, comprehensive screen-reader and custom-theme contrast checks, physical sleep, broader browser and OS coverage, and long-session profiling remain open. Synthetic focus recovery passed. Older synthesized completion timestamps lack reliable provenance. Cross-midnight plans need separate daily blocks. Standalone activity timers and PWA support remain deferred.
- Phase 11.4 Habits and Routines is the next feature-development milestone.
- Release-preparation checks passed all 131 tests, lint, a warning-free build, and Git whitespace validation. The isolated production preview loaded the assets and five deferred views, showed 0.4.0-beta.1 on hover and focus, and kept a running task timer across navigation. The final minified entry is 420.08 kB and entry gzip is 117.14 kB.

## Phase 11.4.1 and 11.4.2 habit architecture and persistence

- Habits and routines are separate workspace entities. IndexedDB v5 adds only the habit definitions, effective configurations, pauses, daily entries and immutable credit receipts. Habit entries use a composite habit/date key. A receipt uses a unique operation ID. The upgrade preserves existing collections and settings, including active timer and Focus records, and initializes missing preferences without seeding an existing empty workspace.
- Habit creation pins an IANA timezone and the current workspace week start. Schedule and measurement changes take effect the next local day for fixed schedules or the next weekly boundary for edits involving flexible schedules. Historical entries keep their configuration reference. Duration uses integer seconds. Numerical amounts and targets use safe scaled integers with a configured precision of zero to six decimal places.
- Progress and its credit receipt commit together. Additive logging reads current progress inside the transaction. Absolute corrections and skip changes check the entry revision, and metadata, lifecycle and pause changes check the habit revision. A correction that newly qualifies a day has no completion timestamp. Rest, pauses, archives and skips are neutral and keep recorded work intact. Flexible quotas shrink to eligible days. Misses are derived from the calendar and never create rows or overdue tasks.
- Habit writes use the existing Web Locks adapter, native IndexedDB transactions, generation checks and workspace invalidation. Indexed range queries load history separately from ordinary workspace refreshes. Category deletion clears habit links without touching their history. Archival preserves history. Permanent deletion requires confirmation. Undo uses a generation-bound, expiring operation token and restores the deleted data with fresh editable revisions. Restoration leaves missing categories unset.
- Export, import, reset, manual snapshots and pre-replacement recovery include habit records in the existing atomic workspace operation. Imports validate references, keys, schedules, revisions and replayed credit totals. Older backups supply empty habit collections. Runtime deletion markers stay local and are cleared on workspace replacement.
- Phase 11.4.2 passed 142 tests, lint, and a warning-free production build. The main chunk is 427.87 kB minified and 119.17 kB gzip. Disposable Edge checks used the published v0.4.0-beta.1 assets on localhost to verify a blocked v4 upgrade and unchanged legacy stores. A separate empty v4 fixture stayed empty. A temporary harness verified native two-tab logging with and without Web Locks, storage invalidation, reload, exact-file reimport, reset, snapshot restoration, and malformed import rejection. The production preview loaded under /Daymark-organiser/. No browser harness is shipped.
- Phase 11.4.4 adds routine management and a single resumable run per workspace, with confirmation before switching. Phase 11.4.5 separates shared timer ownership and Focus work from planner and goal integration. Phase 11.4.6 adds optional Overview widgets and accessibility verification. Phase 11.4.7 owns the integration audit and beta readiness. Explicit timezone migration and background reminders remain deferred. Version 0.4.0-beta.1 is unchanged.

## Phase 11.4.3 habit management, logging, and consistency

- Habits & Routines is a lazy-loaded destination with Today, All Habits and History. All Habits includes archive filtering, pending schedule revision and cancellation, pauses, duplication and confirmed deletion with undo. In-app reminders appear on Today after the selected time in the habit's pinned timezone.
- Today logs binary, exact scaled numerical and manual duration progress. Contributions accumulate beyond targets, while progress bars stop at 100%. Corrections set a revision-checked total and preserve earlier receipts. Historical corrections do not synthesize a completion timestamp. Skip and undo preserve logged work.
- Consistency uses closed eligible days or weeks. Neutral periods neither extend nor interrupt streaks. Flexible quotas shrink with eligible opportunities and closed weeks are assigned to the month of their final nominal date. Rates combine completed and eligible counts. Day and week streaks keep separate units, and current open progress is shown separately.
- Today memoizes its summaries over generation-checked habit snapshots. The management list queries metadata without daily history, and History uses indexed month and selected-date queries. Selected totals and contributions only display together when their entry revisions match. The existing workspace invalidation channel carries a habit scope after commits. Foreground reconciliation rereads authoritative data, and a new workspace generation remounts open editors.
- Validation passed 148 tests, lint and a warning-free build. The main entry is 431.70 kB minified and 120.70 kB gzip. The lazy habit route is 37.24 kB JavaScript and 3.71 kB CSS minified. A disposable Edge production-preview run covered all schedule and measurement types, double-submit prevention, history correction, skip undo, reminders, lifecycle and pending changes, cross-tab logging with and without Web Locks, stale corrections, category unlinking, exact backup download and reimport, and replacement of an open editor. A suppressed storage notice recovered on browser tab activation. Keyboard activation, modal trapping and focus restoration, calendar arrow keys, reduced motion, all seven requested widths, Light, Dark, AMOLED and one custom theme passed smoke checks.
- Workspace replacement queues habit writes in bounded batches within the same transaction. One local production-preview sample with 104 habits, 47,804 daily entries across nearly four years, 1,009 tasks, 20,000 fixture timer sessions and 120 planned blocks measured 3.87 seconds to import and commit, 2.83 seconds for first populated habit navigation, and 84 ms for the first history month. First navigation with an empty habit collection was 340 ms. Full assistive-technology, surface-wide contrast and cross-browser testing remain open. Phase 11.4.4 awaits approval.

## Phase 11.4.4 schema decision

- The v5 schema creates the five habit stores. Phase 11.4.4 uses an additive v6 upgrade for independent routine definitions and runs. Existing v5 databases keep their stores and records. If workspace preferences are absent, the upgrade initializes them without seeding an existing empty workspace. Definition IDs and run IDs are stable, with unique run indexes for scheduled date ownership and the workspace's single resumable run.

## Phase 11.4.4 routine management, execution, and history

- Routines support manual, daily and selected-weekday activation in a pinned timezone. A run keeps its nominal date, definition and ordered step snapshot. Switching requires the currently displayed run identity and explicit confirmation. The previous run ends incomplete when the new run commits. Required steps all need completion before Finish. Pausing and resuming preserve outcomes, and a manually ended run keeps completed and skipped steps.
- Habit-linked steps record a contribution only through the explicit logging form. Its entry and stable receipt commit with the step in a generation-checked IndexedDB transaction. Routine controls check the run revision, and linked forms also check the habit date and configuration version. Reopening writes an immutable reversal receipt that targets only the original step credit. Independent binary checks, additive logs and later absolute corrections are preserved. The saved routine step and habit measurement remain readable in history.
- Routine removal ends an active run and keeps execution history and credited habit progress. Undo restores the template when its deletion token is current. Habit removal detaches live routine links atomically and keeps execution snapshots. Habit undo only relinks definitions that retain the detachment revision. During a linked habit's deletion undo window, reopening an already credited step waits for undo or expiration to protect its receipt.
- Backups and snapshots include both routine stores. Import validates snapshots, schedule slots, references and credit provenance. Workspace replacement turns incoming active or paused runs into interrupted history and releases their scheduled slot for an explicit new start. Ordinary workspace refreshes exclude routine runs and credit receipts. Routine history reads 25 indexed records at a time.
- Validation passed 156 tests, lint and a warning-free build. Disposable Edge checks covered a blocked v5-to-v6 upgrade, preserved habit records and an empty task collection, all activation modes, running and paused reload, competing starts with and without Web Locks, simultaneous linked-step edits, source reversal, history, routine deletion and undo, exact backup reimport, and snapshot restoration. A suppressed storage notice recovered on actual browser tab activation. Keyboard, focus, 320 through 1920 px, reduced motion and all four theme smoke checks passed.
- The minified entry is 438.45 kB and the lazy Habits & Routines chunk is 64.58 kB of JavaScript and 4.19 kB of CSS. One disposable preview with 7,002 routine runs across multiple years measured 1.07 seconds for import, 361 ms for export, 327 ms for initial populated navigation, 328 ms through Today rendering, and 73 ms for the first indexed history page. The Phase 11.4.3 large workspace used a different mix of habits, tasks and timer history. Comprehensive assistive-technology, theme contrast, and cross-browser verification remain open.
- Phase 11.4.5a is next and owns shared timer ownership and Focus integration. Routine step duration remains an estimate. Phase 11.4.5b owns planner and goal integration. Phase 11.4.6 owns optional Overview widgets and accessibility verification, and Phase 11.4.7 owns the final integration audit. Version 0.4.0-beta.1 remains unchanged.

## Phase 11.4.5a compatibility decision

- Keep the existing active timer setting, coordinator lock and IndexedDB transactions. Normalize legacy task owners from taskId while retaining task timer APIs, block attribution, reset and undo. The shared owner is a task ID, a habit ID, or a routine run and step ID. Task sessions remain on their tasks so the goal period resolver, planner attribution and task controls retain their current sources.
- Add an IndexedDB v7 measuredSessions store for habit and routine time. Existing v6 databases enter the additive upgrade path. A routine step linked to a duration habit owns one measured session, indexed for both the execution and attributed habit. Eligible portions produce date-keyed receipts in the same transaction. Routine history reads the canonical session by run, independently of temporary step outcomes.
- Retain the single Focus record and match owner plus segment on transitions. Switches require the captured active segment and consent. Settlement caps an attached Focus segment at the saved deadline. Habit and routine lifecycle changes settle or pause only related owners. Measured sessions and their receipts travel together in exports and recovery snapshots. Incoming workspaces start without live timer state.

## Phase 11.4.5a shared timing, Focus, and recovery

- The active_task_timer setting is the single workspace slot for tasks, duration habits, and individual routine steps. Legacy task segment identity and planner block attribution are retained. New owner switches compare the captured segment and confirmation before atomically settling and replacing it. Task reset and undo remain task-only.
- A finalized measured segment has one canonical record. Routine owners carry execution and step IDs and retain snapshot names and estimates. Attributed habit time is split at pinned local day boundaries using actual elapsed seconds. Only dates with an eligible duration configuration receive a unique session-and-date credit. Measured records keep elapsed time even when the credited total is lower.
- Habit archive and deletion settle related work before the lifecycle change. A standalone habit timer stops when the current date is skipped or paused. Routine step completion and skip settle only that step. Routine pause records the current segment and retains a paused marker. Resume restarts only the matching timer paused by that routine. Routine end, replacement, archive, and deletion settle its timer. Step reopen reverses only any explicit completion credit. Recorded measured time survives reopening and deletion undo never restarts a timer.
- Focus can adopt a matching habit or routine segment without restarting. Global controls and routine pause/resume keep an associated countdown synchronized. Work settles no later than its saved deadline. Breaks leave measured time alone, and neither timer nor Focus completion finishes a step. The task goal resolver and planner continue to use task sessions only.
- Export and recovery snapshots include a projected copy of eligible live elapsed time and matching credits. Backup validation checks measured session identity, timestamps, duration, routine provenance, and credit allocation. Import and restore clear live timer and Focus state and keep the existing interrupted-run policy.
- Validation passed 164 tests, lint, and a warning-free build. Disposable Edge checks exercised the held-open v6 upgrade, preserved block attribution, every switch direction, running and paused reload, routine and global controls, habit and routine Focus, deadline and break behavior, exact backup and snapshot restoration, concurrent starts with and without Web Locks, and actual tab activation after a suppressed notice. Keyboard activation, focus after cancelling a switch, seven widths from 320 to 1920 px, reduced motion, and four theme smoke checks passed.
- The main bundle is 451.00 kB minified and 126.04 kB gzip. The lazy Habits & Routines entry is 70.68 kB minified. No readwrite transactions occurred during the observed live display ticks. One disposable mixed-workspace sample with 1,001 routine runs, 1,009 measured sessions, about 10,000 task sessions and 200 fixture habit entries imported in 444 ms and opened the first habit view in 345 ms. The earlier routine-heavy fixture used a different dataset.
- Phase 11.4.5b owns planner and goal integration. Phase 11.4.6 owns optional Overview widgets and accessibility verification. Phase 11.4.7 owns the final integration audit. Broader browser and assistive-technology coverage, physical device sleep, and long-session performance remain open. Version 0.4.0-beta.1 is unchanged.

## Phase 11.4.5b compatibility decision

- Keep the existing Timeline, work classification and shared timer slot. Legacy task blocks keep their task IDs, and the association adapter exposes them as typed task links. Habit and routine associations are separate from block classification and share the existing revision and undo rules. The additive v8 upgrade adds indexes for live entity links and canonical sessions by block, without rewriting existing rows.
- Explicit planner starts capture the block revision and check ownership inside the timer transaction. Routine blocks start executions without starting timers. Individual steps can explicitly use the block, and each measured segment carries at most one block ID. Moving a block leaves session timestamps and attribution intact. Calendar occupancy includes all blocks, while Activity creates work demand and Personal reserves capacity.
- Add the four tracking methods to the existing goal resolver. Dated habit completion goals require genuine recorded timestamps. Duration goals use canonical measured intervals. Consistency combines closed-day or closed-week counts and assigns each opportunity to the half-open goal period containing its close instant. A flexible week can yield unavailable daily results until it closes. Goal closure and affected mutations share the same transaction, and frozen results keep their source labels and counts.

## Phase 11.4.5b planner and goal integration

- A block has at most one live association. Task blocks retain their stored task IDs, while Activity and Personal blocks can carry a habit or routine ID. IndexedDB v8 adds live association and measured block indexes. Upgrading v7 leaves every stored row in place. New habit links require eligibility for the selected planning date. Existing links can remain when eligibility changes or the source is archived. Duration suggestions are optional and editable. Scheduling has no effect on an owner's credit, completion, execution, or timer.
- Explicit planner starts validate the block revision and persisted owner before using the shared timer slot. A routine run starts without a timer. Individual steps can attach their segments to the same block. Pause, resume, Focus adoption and finalization preserve the block ID, and each segment contributes to block actuals once. Planner-date actuals use local midnight boundaries. Habit credit and routine nominal dates continue to use their pinned timezones. Activity contributes work demand and Personal reserves capacity. Both contribute to unique calendar occupancy.
- Removing a block or changing its live owner settles only timing associated with that block. Owner deletion atomically detaches blocks and goal links, keeps the schedule, title, notes and canonical sessions, and checks each detachment revision on undo. Undo never resumes timing. Backups preserve historical block attribution and frozen source names. Import checks live references before atomic replacement and interrupts imported active routine runs.
- Goals explicitly link to habits or routines. Habit completion goals count at most one qualifying date per habit and require genuine timestamps in dated periods. Duration goals sum unique recorded intervals clipped to the period and display running time separately. Consistency weights closed daily and weekly opportunities by their counts. An opportunity at the exact period end belongs to the following period. Empty denominators are unavailable. Routine goals count unique explicitly finished runs with all required steps complete.
- Overdue goal periods settle a matching expired measured Focus receipt before freezing, in the same transaction as the goal update. Goal summaries retain results, source labels and eligible counts after edits or deletion. Workspace generation checks and record revisions still guard writes. Indexed queries load linked sources and visible block history. Finalized planner calculations are memoized independently of live ticks and pointer previews.
- Validation passed 169 tests, lint, a warning-free build, and the Git whitespace check. The five new transaction tests cover typed attribution and round-trip import, ownership cleanup and undo, all four goal methods, measurement clipping across calendar boundaries, and competing Focus settlement with injected rollback.
- Disposable Edge preview checks under /Daymark-organiser/ covered task, habit and routine blocks, keyboard focus restoration, duplicate and delete undo, pause and resume, Focus adoption, two measured steps in one block, explicit routine completion, all four goal editors, controlled daily rollover, exact-file reimport, reload and snapshot restoration. Historical habit correction changed open consistency without changing the frozen completion result. Archival retained block links, and habit and routine deletion detached them while retaining measured work. Two-tab stale writes were rejected both with and without Web Locks. Actual browser tab activation recovered after a suppressed storage notice. A held-open synthetic v7 database exercised the upgrade notice, both indexes, and preservation of a task block and measured record.
- Block and goal editors passed layout checks at 320, 360, 390, 768, 1024, 1440 and 1920 px. Native goal keyboard checks covered association selection, focus wrapping, Escape and focus restoration. Reduced motion and Light, Dark, AMOLED and one custom theme passed smoke checks. Observed live ticks and move and resize previews opened zero readwrite transactions, and pointer release opened one. The main bundle is 479.88 kB minified and 134.31 kB gzip. Comprehensive screen-reader and custom-theme contrast coverage, broader browser and OS checks, physical sleep and long-session profiling remain open.
- Phase 11.4.6 is next and covers optional Overview widgets and accessibility verification. Phase 11.4.7 is the final integration audit. The application remains at 0.4.0-beta.1.

## Phase 11.4.6 Overview integration

- Today’s Habits, Habit Consistency and Today’s Routines use the existing Overview registry. All three are hidden by default and missing IDs append after the saved layout. IndexedDB remains v8. Layout commands read committed preferences inside the generation-checked settings transaction before changing visibility, dimensions or relative order. Widget option patches merge per card and field. Category filters and completed-item options affect only the displayed summary.
- Today’s Habits reads the current local week for each pinned habit timezone and excludes paused, skipped and unscheduled dates from daily completion and remaining counts. Flexible quotas display separately. The widget uses the existing persistence operations and logging dialog. Binary actions validate the captured day, effective definition and entry revision. Simultaneous clicks on the same displayed binary state use the same receipt ID. Numerical and duration additions retain their independent receipts.
- Habit Consistency sums completed and eligible opportunities before calculating percentages. Fixed schedules contribute closed eligible days and flexible quotas contribute closed weeks. With zero opportunities the result is unavailable. Recent activity shows complete, partial, neutral and missed days in text as well as color. The widget reads a bounded calendar range with enough leading dates to evaluate each closing quota.
- Today’s Routines uses the scheduled-date and active-run indexes. An active or paused execution keeps its saved nominal date across midnight. Starting or replacing a run uses the same execution action and explicit switch confirmation as Habits & Routines. Routine estimates remain separate from measured totals, which deduplicate canonical sessions. Today’s Schedule shows typed block names and measured time alongside existing task statistics. Personal Goals and Goal Progress continue to use the existing nine methods.
- Overview and the three card bodies load lazily. Only mounted cards subscribe to workspace changes, focus and pinned-day boundaries. Routine time uses the visible run IDs. The hidden-card path avoids habit entry, credit, routine history and measured-session queries. Goal source reads on Overview depend on a visible goal card. Display ticks update timer controls independently of widget data.
- Validation passed 173 tests, lint, a warning-free production build, and the Git whitespace check. Four new regressions exercise layout and option merging, bounded pinned-date summaries and weighted consistency, idempotent binary actions and stale generation, and active routine summaries across midnight with canonical time deduplication.
- Disposable Edge checks under /Daymark-organiser/ passed native pointer drag, keyboard and emulated touch reordering, card visibility and sizing, and layouts at 320, 360, 390, 768, 1024, 1440 and 1920 px with both sidebar states. Targeted fixes corrected clipped options in small desktop cards, focus after routine step reordering and widget visibility changes, and built-in control contrast. Sampled primary button text measured 6.29:1 normally and 7.90:1 on hover. Sampled card metadata reached at least 5.71:1 across the built-in themes. One custom theme passed smoke checks only.
- Native checks covered habit creation and editing, skip and pause, logging and correction, calendar keyboard navigation, routine editing and switching, the global timer and Focus, planner and goal association controls, direct history navigation, dialog focus and Escape, and reduced motion. The Personal Goals card rendered all nine tracking methods. Today’s Schedule showed the typed plan and its measured actual. Cross-tab checks covered competing binary and additive habit writes, competing routine switches, foreground recovery after a suppressed storage notice, category removal, and rejection of a stale widget form after workspace replacement. Exact downloaded backup import and snapshot restoration preserved widget preferences.
- One disposable mixed workspace had 100 habits and 15,801 dated entries spanning about three years, 3,001 routine runs, 1,000 tasks with 20,000 task sessions, 1,002 measured sessions, 62 blocks, 12 projects, nine goals, and 90 frozen results. Empty and populated Overview rendered in 387 ms and 459 ms, with a 2.98 s import. First activation took 688 ms for Today’s Habits, 558 ms for Habit Consistency and 528 ms for Today’s Routines. The default hidden path generated no widget/history requests in the test, activating Today’s Habits did not request either other card body, and sampled live ticks opened no IndexedDB reads or writes.
- The main entry is 391.49 kB minified and 115.27 kB gzip, down from 479.88 kB minified. Initial HTML-referenced JavaScript is 453.14 kB minified and 135.16 kB gzip. The empty Overview route loads 513.02 kB minified. The full build has 714.43 kB JavaScript minified and 209.35 kB gzip. The widget shell and card bodies remain separate lazy chunks. Comprehensive screen-reader, custom-theme contrast, cross-browser and OS, physical sleep and long-session coverage remain open.
- Phase 11.4.7 owns the final integration audit and release readiness. Keep version 0.4.0-beta.1 until release preparation is approved.

## Phase 11.4.7 final integration audit

### Baseline and audit corrections

- The starting tree matched the published v0.4.0-beta.1 tag at d512c8b, with 27 modified tracked files, 36 untracked files and an empty index. The full test baseline passed 173 tests. The accumulated files cover the approved habit, routine, timer, planner, goal, Overview, test and documentation work. Package files, Vite configuration, publication changelog and database version metadata stayed at their approved values. The working-tree audit found no release QA instrumentation, generated output, credentials or unrelated files.
- Medium severity. A retried habit action could commit overdue goal and measured Focus reconciliation without publishing an invalidation. The retry path excluded the preflight result from its change flag. It now publishes after commit when that preflight changed the workspace. A production-operation regression fails without the correction and also proves a subsequent no-op retry stays quiet.
- Medium severity. The focused task timer action included changing elapsed time in its accessible name, and paused and overtime timer text used low-contrast accent colors. Action names are stable, elapsed time is a separate non-live timer value, and both timer surfaces use theme text tokens and visible focus outlines. The sampled light-theme paused label improved from 1.65:1 to 13.75:1 against its composited background. Edge and Chrome observed the same accessible action name before and after a tick.

### Migration and recovery

- Schema v4 contains the planner. Version 5 adds habit definitions, effective versions, pauses, daily aggregates and receipts. Version 6 adds routine definitions and runs with active and nominal-slot indexes. Version 7 adds canonical measured sessions. Version 8 adds entity and measured-block indexes. These upgrades are additive and initialize missing preferences for an existing empty database without seeding tasks.
- Disposable Edge loaded the actual GitHub Pages v0.4.0-beta.1 bundle, index-BqOjqNXe.js, on the same isolated localhost origin as the candidate. Its native v4 database upgraded directly to v8 in three cases with running task and Focus state, paused task and Focus state, and an intentionally empty workspace. Held older connections exercised the blocked-upgrade notice. Snapshots, layout preferences, IDs, task and block history, settings, related collections, and running or paused state compared equal after the upgrade. Native fixture tests separately opened v5, v6 and v7 workspaces in v8 and checked the resulting schema and preserved records. Approved intermediate-milestone evidence covers the adjacent upgrade steps.
- Exact downloaded v4 and v8 backups reimported in Edge. Reset and a manual snapshot restore preserved data and preferences. Incoming active routine runs became interrupted history, and incoming timer and Focus state remained clear. Nine malformed-file cases preserved the live workspace generation. The cases covered duplicate IDs, invalid calendar dates and timezones, invalid measurements, conflicting credit totals, inconsistent measured intervals, invalid routine state, dangling planner links and unknown goal methods. Automated rollback retains the bounded safety-snapshot rotation and preserves outgoing elapsed work.

### Habits, routines, timers and Focus

- Habit definitions pin the timezone and week start. Calendar eligibility, weekly quotas, past-day corrections and independent measured and manual receipts share the approved selectors and transactional write paths. Native checks compared equivalent Today and monthly History and Overview counts. Automated coverage exercises precision, past corrections, effective-dated versions, skip and pause, closed streaks, cross-month quota assignment and controlled DST. Derived misses remain calendar results without task records.
- A routine keeps one resumable execution and a stable nominal date with a saved step snapshot. Completing a linked step records its own receipt, and reopening targets that receipt while preserving independent logs and measured time. Native contention verified one receipt and one active run. Tests cover all measurement types, stale source and revision checks, ineligible credit, rollback and revision-safe undo.
- Tasks, duration habits, ordinary routine steps and duration-linked routine steps share one authoritative timer setting. Disposable Edge exercised all 12 directed switches, a cancelled switch, running and paused reload, task reset and undo, standalone Focus isolation, and canonical time from linked routine steps. Automated checks cover tick-independent deadline settlement, delayed reconciliation, break isolation, multiple days and DST, phase and configuration boundaries, and preservation of elapsed work that receives no habit credit.

### Planner, goals, Overview and concurrency

- Planner schedules remain independent of completion. Task, habit and routine attribution keeps one block identity per segment. Measured and manual logs remain separate. Native checks exercised competing revisions and measured actuals. Existing production-path tests cover rescheduling, detachment, undo, mixed occupancy, availability, overlapping intervals and back-to-back boundaries.
- All nine goal methods were checked. An additional operation test creates and round-trips the 33 supported method and cadence combinations and verifies rejection of dated task percentages. Habit consistency with zero closed opportunities remains unavailable. Goal windows are half-open and retain their pinned zone and week start. Relevant writes and expiry settle through the same transaction, and frozen labels, values and counts survive later edits. Automated controlled-clock coverage verifies exact-boundary attribution and rollback.
- The three optional Overview cards preserve the existing layout and load independently. Native browser tabs with Web Locks enabled and disabled exercised additive logging, stale corrections, competing runs and timers, a competing linked step receipt, stale Stop, foreground recovery after a suppressed notice, competing planner changes, merging widget preferences and concurrent goal closure. Automated transaction harness checks injected failures, receipt retries, and workspace generation and revision guards.

### Application and accessibility

- The production preview under /Daymark-organiser/ loaded JavaScript, CSS, the favicon and lazy chunks. Native checks covered all existing views, Quick Capture tags, optional scheduling, priority order, inline category creation, subtasks, scoped recurrence edits, both missed policies, tracked and planned occurrence protection, project editing, milestone completion, task archive and restore, keyboard shortcuts and the version tooltip. Chrome repeated editor layout and dismissal checks at 320, 360, 390, 768, 1024, 1440 and 1920 px in both sidebar states. Edge checked Light, Dark, AMOLED, one custom theme, focus trapping and restoration, and reduced motion. Previous approved widget checks include pointer, keyboard and emulated touch reorder.

### Performance and quality gates

- One disposable mixed fixture contained 100 habits, 15,801 entries and receipts spanning about three years, 24 routines with 3,001 executions, 1,000 tasks with 20,000 task sessions, 1,002 measured sessions, 12 series and overrides, 62 planner blocks, 12 projects, nine goals, a milestone and 90 frozen results. Local timings in ms were 716 for initial application navigation, 388 for empty Overview, 339–484 for populated Overview, 764–1,215 for Habits Today, 97–99 for Habit History, 91 for Routine History, 108–372 for Timeline and 81–136 for Goals. First card activations took 785, 528 and 527 ms. Initial populated import, export and exact reimport took 3,222, 1,427 and 3,743 ms respectively. These samples describe one Windows development environment.
- Sampled timer display ticks issued zero IndexedDB reads or writes, and pointer preview issued zero writes. Two repeated navigation rounds released the observed intervals and listeners. Hidden card content stayed unloaded. The main entry is 391.38 kB minified and 115.20 kB gzip, compared with 391.49 kB and 115.27 kB. Initial JavaScript with preloads is 453.03 kB, compared with 453.14 kB. Total generated JavaScript is 714.31 kB, compared with 714.43 kB.
- Final local gates passed 175 tests with zero failures or skips, lint, the warning-free production build and the Git whitespace check. Git status and diff statistics were inspected. Temporary QA workspaces, fixtures and instrumentation were removed.
- The verified release candidate is ready for v0.4.0-beta.2 preparation. Screen-reader use, comprehensive custom-theme contrast, non-Chromium and additional operating-system coverage, physical sleep and long-session profiling remain open. Timed boundary cases used controlled clocks. Keep the v0.4.0-beta.1 application metadata and wait for explicit approval before changing release documentation or publishing. Advanced analytics, routine automation and presets, recurring time blocks, timezone migration, notifications, PWA and cloud synchronization remain deferred.

### Complete changed-file inventory against v0.4.0-beta.1

**Tracked changes (28)**

- Root and app files include `AGENTS.md`, `src/App.tsx` and `src/index.css`.
- Under `src/components/` the tracked files are `BlockTracking.tsx`, `GlobalTimerIndicator.tsx`, `GoalAssociationsEditor.tsx`, `ProjectGoalEditor.tsx`, `Sidebar.tsx`, `TaskTimerControls.tsx`, `TimeBlockEditor.tsx` and `TodaysSchedule.tsx`.
- Context, persistence and types include `src/context/OrganiserContext.tsx`, `src/context/useOrganiser.ts`, `src/services/db.ts`, `src/services/workspaceBackup.ts` and `src/types/index.ts`.
- Under `src/utils/` the tracked files are `focusWorkflow.ts`, `goalTracking.ts`, `plannerTracking.ts`, `projectGoals.ts`, `timeBlocks.ts`, `timerCoordinator.ts`, `timerUtils.ts` and `workspaceBackup.test.ts`.
- Under `src/views/` the tracked files are `DayTimeline.tsx`, `FocusView.tsx`, `GoalsView.tsx` and `OverviewView.tsx`.

**New files (36)**

- Under `src/components/` the new files are `EntityBlockTracking.tsx`, `HabitForms.tsx`, `HabitHistory.tsx`, `HabitRoutineWidgets.tsx`, `MeasuredTimerControls.tsx`, `OverviewHabitConsistency.tsx`, `OverviewTodayHabits.tsx`, `OverviewTodayRoutines.tsx`, `RoutineEditor.tsx`, `RoutinePanel.tsx` and `habitRoutineWidgets.css`.
- Under `src/services/` the new files are `habitBackup.ts`, `habits.ts`, `measuredBackup.ts`, `measuredTimers.ts`, `planningEntities.ts`, `routineBackup.ts` and `routines.ts`.
- Under `src/types/` the new files are `habits.ts`, `measuredTime.ts` and `routines.ts`.
- Under `src/utils/` the new files are `entityGoals.ts`, `habitConsistency.test.ts`, `habitConsistency.ts`, `habitSchedule.test.ts`, `habitSchedule.ts`, `measuredTime.ts`, `overviewHabitSummaries.ts`, `overviewWidgets.ts`, `routineSchedule.ts`, `useMeasuredSessions.ts`, `useOverviewWidget.ts`, `usePlannerEntities.ts` and `usePlannerMeasured.ts`.
- The remaining new files are `src/views/HabitsView.tsx` and `src/views/habits.css`.

## v0.4.0-beta.2 release preparation

- Phase 11.4 development and the final integration audit are complete. The 64 application and audit paths above match the approved baseline. Preparation updates AGENTS.md and adds tracked modifications to `.github/ISSUE_TEMPLATE/bug_report.md`, `CHANGELOG.md`, `README.md`, `package.json`, and `package-lock.json`. The final release inventory is 33 modified tracked files and 36 new files.
- Package metadata supplies the full version in the compact sidebar BETA tooltip. The application remains local-first and uses IndexedDB v8. Preserve the additive upgrade, blocked-open handling, existing IDs, intentionally empty workspaces, atomic replacement, and support for older backups.
- The workspace has one authoritative timer across tasks, duration habits, and routine steps. Stable segment IDs deduplicate measured sessions, and a duration-linked routine step owns one canonical session. Its eligible habit credit is split by the habit's pinned local dates. Manual logs and reversible step contributions are separate from measured work.
- Habits use effective-dated rules and pinned timezones and week starts. Consistency weights closed eligible opportunities and is unavailable with a zero denominator. Routines keep a stable nominal date and step snapshot, one resumable run, and explicit outcomes. Import clears live timers and Focus and interrupts incoming active runs while retaining history.
- Planner attribution is explicit and one block per segment. Deleting or moving a block preserves historical measured work. Relevant writes settle elapsed Focus work and freeze overdue goal periods in one transaction. Frozen results retain original values and settings. Generation and revision checks guard stale writes and undo. Native tab foreground recovery was verified after a suppressed notification with and without Web Locks.
- The release test baseline is 175 passing tests with no failures or skips. Lint, the production build and Git whitespace checks passed. The versioned build reports 391.38 kB minified, 115.21 kB gzip, 453.03 kB initial JavaScript and 714.31 kB total JavaScript. The gzip result is 0.01 kB above the pre-version audit.
- The disposable Edge release preview under /Daymark-organiser/ loaded JavaScript, CSS, the favicon and lazy chunks. The compact BETA badge revealed v0.4.0-beta.2 on hover and focus. The preview verified habit logging, routine completion, a planner-linked timer across navigation, measured block history, derived habit-goal progress and the three optional Overview cards. Widget preferences survived reload.
- Comprehensive screen-reader and custom-theme contrast testing, broader browser and OS coverage, physical sleep and long-session profiling remain open. DST and fault-injection coverage includes simulated conditions. Cross-midnight plans use separate daily blocks. Explicit habit timezone migration, background notifications, PWA support and standalone activity timers remain deferred. Older synthesized completion timestamps have limited provenance.
- **Next development milestone** is Phase 12.1 — Advanced Productivity Analytics. Release publication requires explicit authorization and successful live deployment verification.

### Proposed publication commands

These PowerShell commands are prepared for the authorized publication step. Run the preflight and review the complete staged diff before committing.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$releaseBase = 'd512c8b2b156fe49d874875dc7fb9b0f6381a9df'
$releaseTag = 'v0.4.0-beta.2'
git fetch --tags origin
if ((git branch --show-current) -cne 'master') { throw 'Expected master.' }
if ((git rev-parse HEAD) -cne $releaseBase -or (git rev-parse origin/master) -cne $releaseBase) {
    throw 'Release base has changed.'
}
if (git tag --list $releaseTag) { throw 'Local release tag already exists.' }
if (git ls-remote --refs origin "refs/tags/$releaseTag") { throw 'Remote release tag already exists.' }
if (git diff --cached --name-only) { throw 'Expected an empty index.' }

$releaseTracked = @(
    '.github/ISSUE_TEMPLATE/bug_report.md'
    'AGENTS.md'
    'CHANGELOG.md'
    'README.md'
    'package-lock.json'
    'package.json'
    'src/App.tsx'
    'src/components/BlockTracking.tsx'
    'src/components/GlobalTimerIndicator.tsx'
    'src/components/GoalAssociationsEditor.tsx'
    'src/components/ProjectGoalEditor.tsx'
    'src/components/Sidebar.tsx'
    'src/components/TaskTimerControls.tsx'
    'src/components/TimeBlockEditor.tsx'
    'src/components/TodaysSchedule.tsx'
    'src/context/OrganiserContext.tsx'
    'src/context/useOrganiser.ts'
    'src/index.css'
    'src/services/db.ts'
    'src/services/workspaceBackup.ts'
    'src/types/index.ts'
    'src/utils/focusWorkflow.ts'
    'src/utils/goalTracking.ts'
    'src/utils/plannerTracking.ts'
    'src/utils/projectGoals.ts'
    'src/utils/timeBlocks.ts'
    'src/utils/timerCoordinator.ts'
    'src/utils/timerUtils.ts'
    'src/utils/workspaceBackup.test.ts'
    'src/views/DayTimeline.tsx'
    'src/views/FocusView.tsx'
    'src/views/GoalsView.tsx'
    'src/views/OverviewView.tsx'
)
$releaseNew = @(
    'src/components/EntityBlockTracking.tsx'
    'src/components/HabitForms.tsx'
    'src/components/HabitHistory.tsx'
    'src/components/HabitRoutineWidgets.tsx'
    'src/components/MeasuredTimerControls.tsx'
    'src/components/OverviewHabitConsistency.tsx'
    'src/components/OverviewTodayHabits.tsx'
    'src/components/OverviewTodayRoutines.tsx'
    'src/components/RoutineEditor.tsx'
    'src/components/RoutinePanel.tsx'
    'src/components/habitRoutineWidgets.css'
    'src/services/habitBackup.ts'
    'src/services/habits.ts'
    'src/services/measuredBackup.ts'
    'src/services/measuredTimers.ts'
    'src/services/planningEntities.ts'
    'src/services/routineBackup.ts'
    'src/services/routines.ts'
    'src/types/habits.ts'
    'src/types/measuredTime.ts'
    'src/types/routines.ts'
    'src/utils/entityGoals.ts'
    'src/utils/habitConsistency.test.ts'
    'src/utils/habitConsistency.ts'
    'src/utils/habitSchedule.test.ts'
    'src/utils/habitSchedule.ts'
    'src/utils/measuredTime.ts'
    'src/utils/overviewHabitSummaries.ts'
    'src/utils/overviewWidgets.ts'
    'src/utils/routineSchedule.ts'
    'src/utils/useMeasuredSessions.ts'
    'src/utils/useOverviewWidget.ts'
    'src/utils/usePlannerEntities.ts'
    'src/utils/usePlannerMeasured.ts'
    'src/views/HabitsView.tsx'
    'src/views/habits.css'
)
if (Compare-Object -ReferenceObject ($releaseTracked | Sort-Object) -DifferenceObject (git diff --name-only HEAD | Sort-Object)) {
    throw 'Tracked changes differ from the approved release scope.'
}
if (Compare-Object -ReferenceObject ($releaseNew | Sort-Object) -DifferenceObject (git ls-files --others --exclude-standard | Sort-Object)) {
    throw 'Untracked paths differ from the approved release scope.'
}
git add -u -- @releaseTracked
git add -- @releaseNew
git diff --cached --check
git diff --cached --stat
git --no-pager diff --cached
```

After the staged review and successful validation, create and verify the commit and tag, then push them atomically.

```powershell
npm.cmd test
npm.cmd run lint
npm.cmd run build
git commit -m 'release: publish v0.4.0-beta.2 with habit tracking, reusable routines, shared timers, planner integration, and expanded goal analytics'
git tag -a v0.4.0-beta.2 -m 'Daymark Organiser v0.4.0-beta.2'
if ((git cat-file -t refs/tags/v0.4.0-beta.2) -ne 'tag' -or (git rev-parse 'v0.4.0-beta.2^{}') -ne (git rev-parse HEAD)) {
    throw 'The annotated release tag does not point to the release commit.'
}
git push --atomic origin master refs/tags/v0.4.0-beta.2
git ls-remote origin refs/heads/master refs/tags/v0.4.0-beta.2 'refs/tags/v0.4.0-beta.2^{}'
```

### Post-deployment verification

1. Confirm GitHub Actions passed the Node.js 24 tests, lint, and production build, then deployed GitHub Pages for the commit targeted by the annotated tag. Match the workflow SHA, deployment SHA, remote master SHA, and peeled tag SHA.
2. Open the live application using a disposable browser profile. Confirm JavaScript, CSS, favicon, and lazy views load under /Daymark-organiser/. Check the compact BETA badge by hover and keyboard focus for v0.4.0-beta.2.
3. Create and log a habit, run and finish a routine, and switch shared timer owners. Verify the timer survives navigation and reload, and check saved measured time afterward.
4. Start a timer through a linked planner block and verify its measured actual. Configure and exercise a derived goal. Enable and reorder the new Overview widgets and check the layout and data after reload.
5. Download a small disposable backup and reimport the exact file. Verify habit, routine, planner and goal history and timer sessions. Keep the existing user workspace untouched.
6. Publish the GitHub release only after these checks pass and publication is authorized. Use the complete dated CHANGELOG.md entry as the GitHub release description, including known limitations.

### Proposed GitHub prerelease

Use the title **Daymark Organiser v0.4.0-beta.2** and tag **v0.4.0-beta.2**. With an authenticated GitHub CLI, the following publishes the exact dated changelog entry from the tagged commit.

```powershell
$releaseChangelog = (git show 'v0.4.0-beta.2:CHANGELOG.md') -join "`n"
$releaseNotes = [regex]::Match($releaseChangelog, '(?ms)^## \[0\.4\.0-beta\.2\] - 2026-12-07\n.*?(?=^## \[|\z)').Value.TrimEnd()
if (-not $releaseNotes) { throw 'Versioned release notes are missing.' }
$releaseNotesFile = [IO.Path]::GetTempFileName()
try {
    Set-Content -LiteralPath $releaseNotesFile -Value $releaseNotes -Encoding utf8NoBOM
    gh release create v0.4.0-beta.2 --repo 99ms/Daymark-organiser --verify-tag --prerelease --latest=false `
        --title 'Daymark Organiser v0.4.0-beta.2' --notes-file $releaseNotesFile
} finally {
    Remove-Item -LiteralPath $releaseNotesFile
}
```
