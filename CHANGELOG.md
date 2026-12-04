# Changelog

All notable changes to the Daymark Organiser project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
