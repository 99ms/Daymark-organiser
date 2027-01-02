# Daymark Organiser

[![Version v0.6.0-beta.2](https://img.shields.io/badge/version-v0.6.0--beta.2-blue)](CHANGELOG.md#060-beta2---2027-01-02)

Daymark is a local-first personal productivity manager. Plan your days, build habits, run routines, track time, and review progress across projects and goals. Daymark requires no account and keeps your workspace in your browser.

[Open the live application](https://99ms.github.io/Daymark-organiser/)

## Tasks and recurring work

Create, prioritize, tag, and categorize tasks. Quick Add understands inputs such as `Review notes tomorrow at 6pm high priority`. Tasks can stay unscheduled or have a date, time, and estimated duration. Recurring tasks support occurrence-only and future-series edits, plus Skip or Keep policies for missed dates. Each occurrence retains its own subtasks, completion, and timer history.

## Daily planning and workload

Day View opens in List mode by default. Switch to Timeline to schedule tasks, habits, and routines in one or more blocks, or add activities, breaks, and personal time. Block dates and durations are independent of task deadlines and estimates. Move, resize, duplicate, or delete blocks, and use the editor as a keyboard and touch alternative to dragging. Narrow or crowded schedules have a chronological agenda.

Set weekly availability with split working hours, non-working days, or unconfigured days. The planner shows overlaps, outside-hours work, remaining capacity, and overbooking. Week, Month, and Upcoming views provide longer planning horizons.

## Habits and routines

Build daily habits, pick specific weekdays, or set a flexible weekly target. Record a completion, an amount, or a duration. Correct past entries, skip a day, schedule a pause, or archive a habit and restore it later. Calendars, heatmaps, streaks, and consistency summaries help you review past activity. Changes to a habit's schedule or measurement preserve its earlier history.

Save routines as ordered steps, with required and optional steps. Use a daily or weekday schedule or start a routine manually. Pause and resume a run, explicitly finish it, and review past outcomes. Link a step to a habit to log progress as part of that run. Each workspace keeps one resumable routine.

## Shared timers and Focus Mode

One timer is shared across tasks, duration habits, and routine steps, including across tabs. Switch owners explicitly and use the global timer bar across views. Start from a linked Timeline block to compare planned and recorded time. A routine block can collect time from multiple steps, and measured routine time is shown separately from estimates.

Focus Mode offers 25-minute work and five-minute break presets. Choose a task, duration habit, or eligible routine step to record work, or use a standalone countdown. Tracked work is capped at the saved Focus deadline, breaks add no tracked work, and the next phase starts manually.

## Task templates, routine presets, and reminders

Open **Templates** to save a task or checklist for reuse. Add tasks directly or copy details from existing tasks. Applying a template creates fresh, open tasks with unchecked subtasks. Send them to Quick Tasks or choose a shared due date to use any saved due times and reminders.

In **Habits & Routines**, open **Routines** and expand **Routine presets** to start with a morning plan, focus preparation, end-of-day shutdown, or weekly planning routine. Review the draft and adjust its steps or activation before saving. Saved routines can also be duplicated.

Turn on **In-app reminders** in Settings. Tasks need a due date, due time, and reminder offset. Habits use their saved reminder time in their pinned timezone. Alerts appear while Daymark is in the foreground. Returning within 15 minutes can recover a recent reminder missed in the background.

## Projects, goals, and milestones

- **Projects** group related tasks and show completion, estimated effort, planned work, recorded time, and upcoming milestone deadlines. Edit dates and lifecycle status, archive and restore, or delete the project while keeping associated tasks and their history.
- **Goals** offer nine tracking methods: manual progress, completed tasks, long-term task completion percentage, tracked task time, completed milestones, qualifying habit completions, recorded habit duration, weighted habit consistency, and completed routines. Choose a daily, weekly, monthly, or long-term period where supported. Link the records that count toward each derived goal. Existing goals stay manual until you change their tracking method.
- **Milestones** belong to a project or goal. Set optional deadlines, complete and reopen them manually, and reorder them with keyboard-accessible controls. Completion is independent of linked tasks and owner status.
- **Goal history** retains meaningful closed-period results, including the tracking configuration and target at the time. Browse prior results from the Goals view.
- **Notes** stay in the same local workspace.

## Overview and personalization

Arrange, resize, and hide Overview widgets. Track active projects, goals, upcoming work, and daily priorities. Top Priorities, Upcoming Schedule, and Overdue Tasks have independent priority filters. Enable Today's Schedule, Today's Habits, Habit Consistency, or Today's Routines whenever you want them. Choose Light, Dark, or AMOLED, or create a custom theme in Settings.

## Statistics and CSV exports

Use Summary, Time, Planning, Tasks, Habits & Routines, and Projects & Goals to explore retained activity. Choose a 7-, 30-, or 90-day range or enter inclusive dates. Group trends by day, week, or month and compare with the preceding period of the same length. Category applies to tasks and habits, project and priority apply to tasks, and activity and archive filters apply where the report has the relevant owner information. Each report can download a CSV with its date range and units.

Recorded time separates finalized sessions from a running segment, which remains provisional. Planning compares retained blocks with attributable work. Task estimation compares current estimates with retained lifetime recorded time for matched tasks. Habit consistency weights closed eligible opportunities. Routine completion uses terminal executions. Frozen goal results preserve their saved dates, targets and units.

Statistics uses current classifications, plans, and estimates. Earlier classifications and estimates, rescheduling events, removed records and finalized Focus provenance are unavailable. Undated legacy time is shown separately from dated time. Blank CSV values represent missing or unavailable data.

## Daily, weekly, and monthly reviews

Open **Reviews**, choose a cadence, and select a period. A draft captures retained activity and gives you space for reflections, self-assessments, and next-period priorities. Review workload, estimates, habits, routines, and project, goal, and milestone progress alongside the preceding period. Monthly reviews read the underlying activity directly.

After the period closes, refresh the metrics before finalizing. A finalized review keeps its captured figures and reporting calendar. Reopen it to edit reflections, and refresh only when you want a new capture. Use **History** to filter saved reviews by cadence, status, or date and search reflections.

Write one priority per line. **Create task** and **Schedule task** open the task editor for a selected priority. Saving the task is a separate action. Enable the optional **Reviews** widget for period shortcuts, drafts, and recent finalized reviews. **Export saved review** downloads Markdown from the saved record. Workspace JSON backups carry every review and its saved snapshot.

---

## ⌨️ Keyboard Shortcuts

- `N`: Open the new task editor
- `T`: Jump to Today
- `D`: Day view
- `W`: Week view
- `M`: Month view
- `P`: Projects view
- `F`: Focus mode
- `Ctrl / Cmd + K`: Open search
- `Esc`: Close open modal

---

## 🛠️ Tech Stack

- **UI Framework**: React (`^19.2.8`) & React DOM
- **Language**: TypeScript (`~6.0.2`)
- **Build Tool**: Vite (`^8.2.0`)
- **Date Utilities**: `date-fns` (`^4.4.0`)
- **Iconography**: `lucide-react` (`^1.31.0`)
- **Local Database**: `idb` (`^8.0.3` IndexedDB wrapper)
- **Styling**: Vanilla CSS with custom HSL design tokens

---

## 🏗️ Architecture

```text
src/
├── components/     # Presentation components (Header, Sidebar, TaskItem, TaskEditorModal)
├── context/        # OrganiserContext providing state management, snapshots & persistence
├── services/       # IndexedDB, backup validation, snapshots, and sample data
├── types/          # TypeScript domain models (Task, TimeBlock, Project, Goal, Milestone, Note, ThemeTokens)
├── utils/          # Timer coordination, Focus, planner and goal-period calculations
├── views/          # Primary page views (Overview, Day, Week, Month, Focus, Projects, Goals, Notes, Settings)
├── App.tsx         # Main layout wrapper & modal router
├── index.css       # Global design tokens, typography scale, and responsive grid rules
└── main.tsx        # Application entrypoint
```

---

## 🚀 Installation & Setup

### Prerequisites
- Node.js 24 LTS, matching CI and the native TypeScript test runner
- npm

### Installation Steps
```bash
# 1. Clone the repository
git clone https://github.com/99ms/Daymark-organiser.git
cd Daymark-organiser

# 2. Install dependencies
npm ci

# 3. Start local development server
npm run dev
```

Vite prints the local URL. Use the `/Daymark-organiser/` base path when opening the development server or production preview.

---

## 📦 Production Build

Run the same build checks as the deployment workflow, followed by the local Git checks:

```bash
npm test
npm run lint
npm run build
git diff --check
git status
```

To preview the built production application locally:

```bash
npm run preview
```

---

## 🔐 Data, Privacy & Backups

Daymark stores your workspace locally in your browser using IndexedDB v9. Tasks, notes, habits, routines, planner data, goals, and preferences stay on the device. Browser storage is tied to the site and browser profile, so clearing site data or losing access to that profile can remove your workspace and local snapshots.

- **Back up regularly.** In **Settings → Data Resilience & Local Safety**, choose **Export Backup (JSON)** and copy the file somewhere safe. Exports include habit and routine history, planner blocks, timer sessions, projects, goals, milestones, frozen progress, themes, and dashboard preferences. When a timer is running, the export includes a copy of elapsed work without stopping tracking.
- **Recover from a backup.** **Import Backup JSON** validates the file and replaces the workspace atomically. Daymark keeps five rolling local safety snapshots and saves the outgoing workspace before an import, reset, or snapshot restore. The incoming workspace starts with its timer and Focus session cleared. Active routine runs appear as interrupted history with their recorded outcomes preserved.

## Install and use offline

Open Daymark online once and wait for **Settings → Install and use offline** to show that it is ready. Daymark then opens and saves changes in the same browser profile while offline, including views you have yet to visit. The service worker caches app files. Your workspace stays in IndexedDB.

Choose **Install Daymark** when available, or use **Install** or **Add to Home Screen** in your browser menu. When an update is ready, save any open edits, close all Daymark tabs and installed windows, then reopen. The current build stays usable while the update downloads.

---

## 🏷️ Beta Status

This build is **v0.6.0-beta.2**, a beta prerelease. Hover over or keyboard-focus the sidebar **BETA** badge to see the full version. The changelog covers installation, offline use, mobile navigation, and validation. [Changelog](CHANGELOG.md#060-beta2---2027-01-02)

Cross-midnight plans require separate daily blocks. Habit timezone migration, standalone activity timers, and closed-app notifications remain deferred. Comprehensive screen-reader and custom-theme contrast testing, broader browser and operating-system coverage, physical sleep, and long-session profiling remain open. Some daylight-saving-time boundaries and transaction failures were tested under simulated conditions. Completion timestamps synthesized by older versions have limited provenance.

---

## 📄 License

Daymark Organiser is licensed under the **MIT License**. See the [LICENSE](LICENSE) file for details.

