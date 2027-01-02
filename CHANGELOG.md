# Changelog

All notable changes to the Daymark Organiser project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-19

### Added

- Stable Daymark release with offline installation, mobile navigation, task planning, Focus, habits, routines, reviews, and reusable templates.
- Settings can disable single-key shortcuts. Calendar dates support keyboard navigation and the Statistics heatmap offers a text readout.

### Fixed

- Improved built-in theme contrast, form labels, dialog focus and narrow layouts.
- Overview streaks now use recorded task completions. Pages deployment can retry independently of the build.

### Verification

- Node 24 tests, lint and production build passed. Chrome, Edge and Firefox production previews covered accessibility, offline recovery, backups and major workflows. IndexedDB remains v9.
- Full screen-reader, Safari, physical-device and long-session coverage remain open.

## [0.6.0-beta.2] - 2027-01-02

### Added

- **Install Daymark.** Settings shows when offline setup is complete and offers the browser's install prompt where available. Supported browsers can also install Daymark through their own menus.
- **Offline use.** After the first successful online setup, Daymark can reopen offline and load views you have yet to visit. Workspace edits, timers, and JSON backup and recovery continue to use local IndexedDB storage.
- **Mobile navigation.** The menu starts closed, traps keyboard focus while open, and restores focus on dismissal. The layout accommodates mobile safe areas and larger navigation controls, with reduced motion support.

### Reliability and compatibility

- Each offline build caches its own HTML and assets together. An incomplete update leaves the active build usable. A ready update waits for existing Daymark tabs and windows to close before activating.
- The app cache contains production files. Workspace records and backups stay outside Cache Storage. IndexedDB remains v9 and backups keep the existing format.

### Verification and limitations

- All 224 tests passed on Node 24, including four service-worker regressions. Lint and the production build passed. Disposable Edge verified installability, offline reopening, task and timer persistence, exact backup reimport, and waiting and failed updates. Five views passed layout checks at six widths.
- Offline setup precaches 56 files totaling about 983 kB before compression. The app shell and its lazy chunks are available after setup.
- OS-level installation, physical mobile keyboards, cross-browser installation, and comprehensive assistive-technology testing remain open. In-app reminders require Daymark to be open.

## [0.6.0-beta.1] - 2027-01-02

### Added

- **Task templates.** Build reusable tasks and checklists from scratch or copy planning details from existing tasks. Apply a template to Quick Tasks or choose a shared due date. Dated copies can use saved due times and reminder offsets.
- **Routine presets.** Start an editable routine from Morning planning, Focus preparation, End-of-day shutdown, or Weekly planning. Saving creates a routine definition with fresh step identities and manual activation by default.
- **In-app reminders.** Enable reminders in Settings for timed tasks and eligible habits. Alerts appear while Daymark is in the foreground, with up to 15 minutes of catch-up on return. Tasks use their local due time, and habits use their saved timezone and current eligibility.

### Data integrity and compatibility

- Template application inserts the full batch in one transaction. Copies start open with unchecked subtasks. Stale edits and applications are rejected before they can change the workspace.
- Reminder delivery checks the current task or habit and the workspace generation. Local receipts prevent duplicate alerts across tabs. Workspace backups retain the template, routine, and reminder settings and exclude delivery receipts.
- IndexedDB remains v9. Existing v9 workspaces and older JSON backups continue to open.

### Verification and limitations

- All 220 automated tests passed on Node 24, including seven new regressions. Lint and the production build passed. Disposable Edge checks covered template application, stale edits across tabs, presets, task and habit reminders, exact JSON reimport, keyboard focus, six widths, and the three built-in themes.
- Templates and the reminder monitor load on demand. Minified JavaScript with initial preloads is 464.92 kB, up from 461.67 kB in v0.5.0-beta.2.
- Reminder delivery requires an open Daymark tab. Missing local times during a clock change are skipped, and repeated times use the earlier occurrence. Broader browser and assistive-technology coverage and physical device sleep remain open.

## [0.5.0-beta.2] - 2026-12-30

### Added

- **Daily, weekly, and monthly reviews.** Navigate periods, capture retained activity, and write reflections and next-period priorities. Review planned and recorded work, workload and availability, task completion and estimation, habits and routines, time allocation, and project, goal, and milestone progress. Each weekly and monthly capture compares with its previous calendar period. Monthly figures use underlying activity directly.
- **Planning and review history.** Review unfinished priorities and open the existing task editor to create or schedule a task from a selected priority. Find saved reviews by cadence, dates, status, or reflection text and return to the exact saved period.
- **Overview and export.** Enable the optional Reviews widget for current periods, outstanding drafts, recently finalized reviews, and applicable priorities. Download individual saved reviews as Markdown with capture times, figures, reflections, and coverage.

### Data integrity and compatibility

- IndexedDB v9 adds the reviews store and preserves v8 workspace data. A review retains its nominal period identity, timezone, week start, resolved boundaries, and capture timestamp. A changed week start can produce a separate weekly window.
- Finalization requires a closed period and a capture at or after its boundary. Finalized metrics survive subsequent source edits. Reopening preserves the last capture, and a refresh is explicit. Unsaved edits and older browser tabs cannot overwrite a newer review revision or a replacement workspace.
- Workspace JSON backups and safety snapshots preserve all review states and saved metrics. Earlier backups open with an empty review collection. Reviews exclude provisional timer work. History, saved-review navigation, and the widget read review records without recalculating analytics.

### Verification and performance

- All 213 automated tests passed on Node 24, including the 209-test baseline. Lint and the production build passed.
- Disposable Edge checked an actual v8-to-v9 upgrade, two-tab editing and foreground recovery, native Markdown and backup downloads, exact-file reimport, reset and snapshot restore, keyboard navigation, six widths, and four theme smoke checks.
- In one local sample with 1,000 tasks and 20,000 sessions, monthly capture and render took 185 ms. Saved history navigation performed no analytics reads, and sampled live timer ticks opened no IndexedDB transactions.
- Minified JavaScript is 400.06 kB for the main entry, 461.67 kB for the entry plus preloads, and 806.97 kB total. The Reviews view, Overview card, and capture calculation load on demand.

### Known limitations

- Retained records cannot reconstruct earlier plans, estimates, assignments, exact past carryover, deleted activity, or finalized Focus attribution. Open goal observations use the goal windows and progress retained at capture. Unavailable rates are distinguished from zero.
- Comprehensive screen-reader and custom-theme contrast testing, broader browser and operating-system coverage, physical device sleep, and long-session profiling remain open.

## [0.5.0-beta.1] - 2026-12-10

### Added

- Statistics provides six reports for recorded time, planner allocation, task completion and estimation, weighted habit consistency, routine outcomes, project effort, and current and frozen goal results.
- Use trailing or custom date ranges, daily through monthly trends, previous-period comparisons, and applicable category, project, priority, activity and archive filters. Insights disclose the sample behind each observation.
- Download report CSVs with inclusive date ranges, duration units, explicit denominators, and separate finalized and provisional values. CSV output preserves Unicode and escapes formula-like labels.

### Correctness and compatibility

- Time reports deduplicate canonical sessions, split work at zoned midnights, and report concurrent wall time through the saved interval endpoints. Manual habit duration additions stay separate from measured time. Task deadlines use local dates and times. Habit rates use closed eligible opportunities in the pinned calendar, and longest streaks use the selected dates. Routine execution reports use saved step labels and show unavailable estimates as blank in CSV.
- Statistics loads lazily and reads retained records without rewriting history. IndexedDB remains v8. A backup downloaded from the published v0.4.0-beta.2 application imported successfully in the disposable production preview.

### Verification and performance

- 203 automated tests passed, including the 193-test baseline. Disposable Edge checked native CSV files from all six reports, five viewport widths, keyboard activation, built-in and custom themes, cross-tab foreground recovery, and workspace replacement while Statistics was open.
- Minified JavaScript is 391.35 kB for the main entry, 452.94 kB for the entry plus preloads, and 764.62 kB total. Statistics loads in a separate 61.02 kB chunk. Sampled timer ticks opened zero IndexedDB transactions.

### Known limitations

- Historical estimates, plans and classifications use current retained records. The workspace lacks a complete event history for rescheduling, deleted records, and finalized Focus provenance. Undated legacy time cannot be allocated to dates.
- Native Statistics verification used disposable Edge workspaces. Comprehensive screen-reader and custom-theme contrast checks, broader browser and operating-system coverage, physical sleep, and long-session profiling remain open.

## [0.4.0-beta.2] - 2026-12-07

### Added

- **Habits.** Track habits independently of tasks. Choose daily, selected-weekday, or flexible weekly schedules and measure a completion, a number, or a duration. Add to a day's progress, correct prior entries, set pause ranges, skip days, and archive or restore habits. Review current and longest streaks, weighted consistency, historical calendars, and heatmaps. Schedule and measurement changes take effect at the applicable future boundary and preserve earlier history.
- **Routines.** Save reusable routines with ordered required and optional steps. Schedule them daily or on selected weekdays, or start manually. Each workspace keeps one resumable run. Complete it explicitly with recorded step outcomes, including incomplete outcomes. Link steps to habits and review each routine's execution history. Routine estimates and measured time are shown separately.
- **Shared time tracking and Focus.** Use one workspace timer for tasks, duration habits, and routine steps, with explicit confirmation when switching owners. Focus can track any supported owner or run standalone. Work stops accruing at the saved deadline, and breaks record no work.
- **Planner.** Link blocks to tasks, habits, or routines. Start a timer from a block to attribute measured time and compare it with the plan. Multiple routine steps can contribute to one routine block. Deleting a block preserves historical time. Availability, occupancy, remaining capacity, and workload warnings still apply.
- **Goals.** Track qualifying habit completions, recorded habit duration, weighted habit consistency, or completed routines. These join manual progress, completed tasks, task completion percentage, task time, and milestones for nine methods in total.
- **Overview.** Enable Today's Habits, Habit Consistency, and Today's Routines individually. The three cards are hidden by default, load on demand, and preserve existing widget preferences and layouts.

### Improved

- Planner and goal views distinguish planned time, finalized measured work, and provisional elapsed time. Manual habit entries remain separate from timer sessions.
- Habit-linked routine steps give an eligible habit its own contribution. Reopening a step removes the applicable contribution while preserving independent habit logs and measured time.
- Habit consistency uses closed eligible opportunities. The opportunity counts determine how much each selected habit contributes. Zero eligible opportunities are shown as unavailable.

### Fixed

- A retried habit action now notifies other tabs when it reconciles expired Focus work or closes an overdue goal period. A retry with no workspace change stays quiet.
- Small Overview cards keep their controls visible. Routine step reordering and changes to widget visibility restore focus to a usable control.

### Accessibility

- Timer actions keep a stable accessible name as time elapses. Elapsed time is exposed separately without a live announcement on every tick. Paused and overtime labels use higher-contrast theme text, and timer controls have visible keyboard focus.
- Habit, routine, planner, goal, and Overview controls support keyboard interaction. Editor layouts were checked from 320 to 1920 pixels with both sidebar states. Theme smoke checks covered Light, Dark, AMOLED, and one custom theme.

### Performance

- Compared with v0.4.0-beta.1, the minified entry fell from 420.08 to 391.38 kB, entry gzip from 117.14 to 115.21 kB, and initial JavaScript including preloads from 460.30 to 453.03 kB. Total generated JavaScript increased from 552.47 to 714.31 kB as the new features added on-demand code.
- Hidden Overview cards left their code unloaded in the audit. Sampled timer ticks issued zero IndexedDB reads or writes, and sampled planner drag previews issued zero writes.

### Data integrity and compatibility

- Additive IndexedDB upgrades bring schema v4 through v8. A disposable native workspace upgraded directly from the published v4 application, including running and paused Task and Focus state and an intentionally empty workspace. Intermediate schema fixtures were also checked.
- One authoritative active timer and stable session and credit IDs prevent duplicate measured work and credits. A duration-habit-linked routine step records one canonical measured session. Workspace generation and revision checks protect against stale edits, actions, and undo.
- Overdue goal periods close atomically before relevant changes. Frozen results retain their original boundaries, configuration, and recorded values.
- Legacy JSON backups remain supported. Import, reset, and safety-snapshot restore replace the workspace atomically. Exports capture elapsed work without stopping tracking. Imported timers stay stopped, and active routine runs become interrupted history with recorded outcomes preserved.
- Native tabs synchronized with and without Web Locks. Actual tab foregrounding recovered a deliberately suppressed notification.
- The release passed 175 automated tests with zero failures or skips, and lint and build were warning-free. Native preview checks used disposable Edge and Chrome workspaces.

### Known limitations

- Comprehensive screen-reader and custom-theme contrast testing, broader browser and operating-system coverage, physical device sleep, and long-session profiling remain open. DST boundaries and transaction fault injection included simulated conditions.
- Explicit habit timezone migration, background notifications, PWA support, and standalone general-purpose activity timers are deferred. Cross-midnight planner activities require separate daily blocks.
- Completion timestamps synthesized by earlier builds have limited provenance.

## [0.4.0-beta.1] - 2026-12-05

### Daily planning and time blocking

- Day View now offers a Timeline alongside the default List. Both modes share the selected date, and the mode preference survives reload and backup.
- Schedule a task in multiple blocks or add general activities, breaks, and personal blocks. Planned dates and durations are independent of task deadlines and estimates.
- Create, edit, move, resize, duplicate, and delete blocks. Undo can restore a deleted block when its revision still matches. Use the editor as a keyboard and touch alternative to dragging.
- Configure visible timeline hours. A chronological agenda keeps blocks accessible on narrow screens and when schedules are dense or outside the visible hours.

### Availability and workload management

- Set weekly working hours with multiple availability windows per day, explicit non-working days, or unconfigured availability.
- The planner visualizes overlaps and flags conflicts, reserved-time overlap, and outside-hours blocks. Warnings are advisory, and blocks can still be scheduled.
- Workload shows planned work, unique calendar occupancy, remaining available capacity, and overbooking. Remaining task effort subtracts recorded time from known estimates and shows future planned allocation separately.

### Timer and Focus integration

- Start, pause, resume, and stop a task timer from its linked block. The global timer stays synchronized across views, and block attribution survives reload. Open task-linked Focus Mode from the Timeline.
- Compare each block's planned duration with its recorded work and overtime. Day totals allocate work by local calendar time and distinguish attributed work from unattributed work.
- Deleting or relinking a block settles any affected active segment and keeps historical attribution. The app retains one authoritative task timer. Focus work stops accruing at its persisted deadline, and breaks add no task time.

### Project management

- Edit project names, descriptions, colors, start dates, deadlines, and lifecycle status. Archive or restore projects independently of status. Completing a project leaves its tasks and milestones untouched.
- Project deletion atomically clears references in tasks, notes, templates, recurring-series defaults, and goals. It preserves task records, timers, and planned blocks. Undo restores eligible associations while preserving intervening edits.
- Project details show task completion, known and remaining estimates, tasks without estimates, planned work, finalized tracked time, undated legacy totals, and milestone progress for current membership.

### Goal management

- Edit goal details, dates, targets, and units. Manual goals support increments, decrements, and exact corrections. Goals can run daily, weekly, monthly, or long term, with optional start dates, deadlines, and a week-start override.
- Five tracking methods are available: manual progress, completed-task count, linked-task completion percentage, actual tracked time, and completed milestones. Percentage tracking is long-term only, and an empty task set has zero progress. Lifecycle status is independent of meeting a target.
- Link individual tasks, projects, or recurring series from a selected nominal occurrence. Exclude individual occurrences or tasks. Overlapping associations count a task once.
- Existing goals stay manual unless the user opts in. Saved manual progress is preserved. Repeating configuration changes can be queued, revised, or canceled for the next period. Confirmed changes to a long-term measurement retain the previous result.

### Milestones and historical progress

- Create and edit project and goal milestones with optional deadlines. Complete or reopen them manually, reorder with keyboard-accessible buttons, or delete and undo when the owning record still matches.
- Repeating milestone goals credit completions in the applicable period. Rollover keeps existing milestones intact.
- Period results close transactionally and retain their original boundaries, tracking configuration, and outcome. Meaningful summaries are retained indefinitely and displayed in pages of 20. Timer work crossing a period boundary is assigned to the corresponding periods.

### Overview dashboard

- Today's Schedule is an optional widget and stays hidden by default. Active Projects, Personal Goals, and Goal Progress show relevant milestones, deadlines, and tracking methods.
- Existing widget IDs, visibility, ordering, and sizing preferences are preserved. Widgets reflow into one column on narrow screens.

### Data integrity and recovery

- IndexedDB v4 adds indexed time-block storage. Upgrades preserve existing records and intentionally empty workspaces, and a blocked upgrade prompts users to close other Daymark tabs.
- Planner, goal, milestone, and timer operations use authoritative transactions with workspace generation and revision checks. Cross-tab synchronization and stale-edit safeguards protect newer work. Planned blocks and direct goal associations protect recurring occurrences from automatic cleanup.
- JSON exports and safety snapshots include planner data, availability, project and goal metadata, milestones, pending changes, and frozen history. Import, reset, and restore replace workspaces atomically. Exports and outgoing snapshots capture elapsed work, and incoming workspaces start with no active timer or Focus session. Older backups remain supported.

### Performance and accessibility

- Day, Projects, Goals, Statistics, and Settings load on demand. The application shell, workspace provider, and global timer stay mounted. A failed view load offers recovery without losing access to the rest of the application.
- The minified entry fell from 546.18 kB to 420.08 kB, and entry gzip fell from 147.09 kB to 117.14 kB. Initial JavaScript with preloads is 460.30 kB. The Vite chunk-size warning is resolved.
- Finalized timer totals are cached, and goal progress is calculated in the views that display it. Planner and editor layouts reflow responsively. Modal shortcuts stay within the active editor, keyboard focus returns to the invoking control, and reduced-motion preferences are respected.

### Testing and reliability

- All 131 automated tests pass, with clean lint and a warning-free production build. Native Edge checks used disposable production-preview workspaces under the GitHub Pages base path.
- Native verification covered upgrade from the released v0.3.0-beta.2 bundle, blocked and intentionally empty v3-to-v4 upgrades, exact downloaded backup reimport, and two-tab concurrency with Web Locks disabled.
- One local audit sample used 1,000 tasks, 20,000 timer sessions, 230 recurrence slots, 121 daily blocks, 240 milestones, and 85 frozen periods. Populated reload took about 520 ms, and no write transactions were observed during the measured timer ticks or pointer movement. These are single-run observations.

### Known beta limitations

- Actual tab foreground recovery after a missed notification remains unverified. Recovery passed with a synthetic focus event in the browser.
- Comprehensive screen-reader and custom-theme contrast checks, physical device sleep, broader browser and operating-system coverage, and long-session performance profiling remain open. Calendar and Focus transitions were checked with controlled time.
- Completion timestamps synthesized by older builds cannot reliably be distinguished from genuine timestamps. Legacy undated timer totals remain visible on the task and do not contribute to dated goals.
- Cross-midnight planned activities require separate daily blocks. Standalone activity timers, habits and routines, and PWA support remain deferred.

## [0.3.0-beta.2] - 2026-12-04

### Task management

- Priority selectors and settings list Low, Medium, High, and Critical in that order.
- Create unscheduled tasks in Quick Tasks or choose a specific date, daily schedule, or custom recurrence. Due times and estimated durations are optional.

### Recurring tasks

- Independent series definitions support editing **This occurrence only** or **This and future occurrences**, and ending a series after the selected occurrence.
- Choose **Skip** or **Keep** for missed dates. Delete an occurrence and undo the deletion, or move its displayed date without changing its original series slot.
- Completion, subtasks, and timer histories stay with each occurrence. Monthly recurrence clamps to the last day of short months and returns to the original anchor day in longer months.

### Categories

- New tasks default to **No category**. Create and select a custom category in the task editor, or rename, recolor, and delete categories in Settings.
- Deleting a category or project preserves linked tasks and clears references from recurring series defaults.

### Overview

- Top Priorities and Upcoming Schedule show High and Critical tasks by default. Overdue Tasks shows all priorities by default.
- Each of these widgets has its own priority filter. Widget layout and visibility settings are preserved. Filters affect only their widget displays.

### UI and accessibility

- The sidebar shows a compact **BETA** badge. The full version appears on hover or keyboard focus.
- The task editor fits narrow screens, and recurrence controls support keyboard interaction and modal focus restoration.

### Reliability and data integrity

- IndexedDB v3 adds independent series and occurrence slots. Upgrades preserve existing task IDs and show a prompt if another connection blocks the upgrade.
- Recurrence generation commits tasks, occurrence slots, and progress together in bounded batches. Workspace generation checks, cross-tab coordination, and stale edit and undo checks protect newer work.
- JSON backup, import, and safety snapshots include recurrence metadata and accept older backup formats. The migration and recurrence workflows preserve task history, subtasks, timer sessions, and active timer and Focus associations. Workspace replacement settles outgoing timer work and clears the active timer and Focus state.
- The automated suite covers 82 cases, including migration logic, backup validation, bounded generation, and transaction rollback.

### Known beta limitations

- Native migration used a representative v2 fixture held open in another tab. The deployed older bundle and an empty v2 upgrade were not exercised natively.
- Competing recurrence writes were verified in an automated transaction harness. Native generation with Web Locks disabled and real foreground recovery after a missed cross-tab notification remain unverified. Prior synthetic focus recovery passed.
- The editor was exercised at 320, 360, 390, 768, 1024, and 1440 px and smoke-tested in Light, Dark, AMOLED, and one custom theme. Comprehensive screen-reader and custom-theme contrast coverage, real midnight and daylight-saving transitions, physical device sleep, long-session profiling, and exhaustive browser and OS testing remain open.
- Project and goal detail editing and a template application UI remain deferred.

## [0.3.0-beta.1]

### Added

- Per-task timers with start, pause, resume, stop, and reset with undo. Estimates stay separate from actual tracked time, and task cards show remaining time or overtime.
- Persistent global timer controls with a shortcut to the active task. Completed and archived tasks retain read-only tracking history.

### Improved

- Focus Mode integrates 25-minute work and five-minute break presets with task timers. Choose an eligible task or use a standalone countdown. Focus state survives navigation and reload, breaks do not accrue task work, and the next phase starts manually.
- The Focus card, task editor, and Settings recovery controls reflow on narrow screens.

### Fixed

- Task edits preserve unscheduled dates, short estimates, and newer tracking history. Legacy aggregate-only tracking totals display correctly.
- Reopening a recurring task or undoing completion keeps edited or tracked successors. Cleanup removes only untouched occurrences with explicit lineage.

### Accessibility

- Backup import is keyboard-operable. Dialogs keep keyboard focus within the modal and restore it on close. Timer, delete, and notification controls have accessible names, and the Focus countdown does not announce each second.

### Reliability and data integrity

- Timer and Focus state persist in IndexedDB. Cross-tab controls reject stale actions, and delayed Focus reconciliation records work only through the stored deadline. The IndexedDB fallback keeps mutations serialized across tabs where Web Locks are unavailable.
- Import, reset, and snapshot restore replace the workspace atomically. The five-snapshot recovery history captures outgoing elapsed timer work, and restored workspaces start without an active timer or Focus session.
- Backup validation accepts legacy tasks-only files, keeps intentionally empty collections empty, and rejects duplicate IDs and invalid data before replacement.

### Developer tooling and CI

- GitHub Pages builds on Node.js 24 after tests and lint pass. The 60-test suite covers timer lifecycle, Focus deadlines, recurrence, backup normalization, and transaction rollback. Native QA also verified exact-file backup reimport and competing Focus deadlines with and without Web Locks.

### Known limitations

- Actual tab foreground recovery after a missed storage notification remains a manual check. Synthetic focus-event recovery passed in Chromium.
- Screen-reader compatibility, custom-theme contrast, physical device sleep, long-session resource behavior, and cross-browser and OS coverage have not been comprehensively verified.
- Project and goal detail editing and a template application UI remain deferred.

## [0.2.0-beta.3] - 2026-10-12

### Added
- **Modal Focus Management & Dialog Semantics**: Reusable focus management hook (`useModalFocus`) providing automatic initial focus, focus trapping (Tab/Shift+Tab), Escape dismissal, and focus restoration to the trigger element upon close across `TaskEditorModal` and `KeyboardShortcutsModal`.
- **Hashtag Tokenizer & Tag Extraction**: Natural-language quick task capture now extracts `#tag` patterns, normalizes case, deduplicates entries, and attaches them directly to task tags.
- **Accessible Task Controls**: Descriptive, task-specific `aria-label`s on task checkboxes, star toggles, edit, archive, restore, and delete buttons, plus `aria-expanded` and `aria-controls` for progressive disclosure panels.
- **Form Control Associations**: Explicit `htmlFor` and unique `id` pairings across all fields in the task editor, including subtask toggles and delete controls.
- **Semantic Navigation Elements**: Upgraded the sidebar overdue banner from a clickable div to a semantic `<button type="button">` with native keyboard accessibility.

### Improved
- **Natural-Language Time & Date Parsing**: Hardened time token detection by strictly requiring explicit `at` prefixes or AM/PM markers and tying context directly to the matched token, preserving colon-separated numbers like ratios, scores, and chapter verses (`2:1`, `3:16`) without accidental time extraction.
- **Date Token Disambiguation**: Excluded aggressive 2/3 letter shorthands (`td`, `tmw`) from natural-language date parsing to prevent corrupting legitimate English text.
- **Global Shortcut Suppression**: Prevented background keyboard shortcuts (such as `Ctrl+K` and view-switching hotkeys) from firing while modal dialogs are active.

## [0.2.0-beta.2] - 2026-08-26

### Added
- **Productivity Activity Heatmap**: 52-week activity grid in Statistics visualizing daily task completion volume with visibility toggle.
- **Tutorial Task Recovery**: Added a "Restore Tutorial Tasks" option in Settings to safely restore the Getting Started onboarding dataset without overwriting user data.
- **Direct Archive & Restore Controls**: Added direct Archive and Restore action buttons with accessible ARIA labels to task cards.

### Improved
- **Task Completion & Recurrence Integrity**: Hardened completion timestamp synchronization across mutation paths; recurring task completions generate deduplicated future occurrences with reset subtask states and comprehensive undo support.
- **Responsive Layouts**: Enhanced Projects view layout with responsive 12-column grid scaling across mobile, tablet, and desktop screens.
- **Local Date Semantics**: Aligned "Move to Today", overdue detection, and productivity analytics with local calendar dates to eliminate timezone-induced calendar shifts.
- **Import Normalization**: Strengthened JSON backup import validation to defensively normalize task IDs, string titles, due dates, completion timestamps, and subtask arrays.

### Fixed
- **Subtask Editor Persistence**: Fixed a stale task reference in `TaskEditorModal` that could overwrite live subtask changes upon saving task edits.
- **Inbox Quick Capture**: Fixed Quick Capture in the Inbox view defaulting plain tasks to today's date, ensuring unscheduled items remain in the Inbox.
- **Archived Recurrence Occurrence**: Ensured new occurrences generated from archived recurring tasks are created in the active schedule rather than remaining archived.
- **Defensive Subtask Array Handling**: Added defensive fallbacks across all views and context methods to prevent runtime exceptions when handling legacy tasks without subtask arrays.

## [0.2.0-beta.1] - 2026-08-17

### Added
- **AMOLED Theme**: OLED true-black theme (`#000000`) for maximum contrast and battery saving on OLED screens.
- **Customizable Overview Dashboard**: Personalizable widget layout with hidden widget drawer, size presets (1/4, 1/2, 3/4, Full width), and drag-and-drop customization.
- **Drag-and-Drop Layout**: True HTML5 drag-and-drop widget reordering with immediate layout persistence.
- **9 Additional Overview Widgets**: Expanded library with Quick Capture, Mini Calendar, Focus Session, Goal Progress, Task Breakdown, Productivity Trend, Recent Notes, Time Budget, and Inbox widgets.
- **User-Created Custom Themes**: Theme Creator & Live Editor in Settings supporting custom background, text, accent, and surface tokens with live preview and contrast warning indicators.
- **Local Safety Snapshots**: Rolling 5-snapshot local IndexedDB safety net automatically capturing workspace state prior to database resets or backup imports.
- **Workspace Backup Enrichment**: Fully integrated custom themes and overview layouts into workspace JSON backups.

### Improved
- **Responsive Layouts**: Enhanced reflow and off-canvas mobile drawer navigation across desktop, tablet, and mobile screen sizes.
- **Accessibility & ARIA**: Added explicit aria-label tags on Header action buttons and non-blocking contrast warnings in the Theme Creator.
- **IndexedDB Resilience**: Added `blocking()` connection handlers to resolve database version migration locks cleanly.

### Fixed
- **Database Reset Safety Guard**: Fixed an IndexedDB version lock that prevented safety snapshots during database reset.
- **Goal Manual Progress Isolation**: Verified goal progress remains 100% independent from task completion events.

## [0.1.0-beta.1] - 2026-08-14

### Added
- **Initial Beta Release** of Daymark Organiser.
- **Multi-Scale Planning**: Day View, Week View, Month View, and Upcoming Schedule views.
- **Overview Command Center**: 12-column desktop dashboard with progress dial, streak tracker, workload indicator, top priorities, and upcoming schedule.
- **Beginner Onboarding**: Getting Started tutorial dataset introducing priorities, subtasks, recurrence, projects, goals, and Focus mode with a one-click dismissal banner.
- **Task Management**: Color-coded priorities (Low, Medium, High, Critical), custom categories, tags, subtasks, due dates, due times, and task notes.
- **Natural Language Quick Add**: Parse task titles, due dates, times, and priorities from natural text (`N` hotkey).
- **Recurrence Engine**: Support for daily, weekdays, weekly, monthly, and custom recurrence rules.
- **Projects & Goals**: Task grouping by project and progress tracking across daily, weekly, and monthly goals.
- **Standalone Notes**: Markdown notes linkable to tasks and projects.
- **Focus Mode**: Distraction-free Pomodoro timer workspace.
- **IndexedDB Persistence**: Local-first storage using `idb` with JSON export and import capabilities.
- **Keyboard Shortcuts & Search**: Global search (`Ctrl + K`) and fast view switching hotkeys (`T`, `D`, `W`, `M`, `P`, `F`).
- **Themes**: Full Light Mode and Dark Mode support with responsive layout scaling.
