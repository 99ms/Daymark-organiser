# Daymark Organiser

Daymark is a local-first personal productivity manager. Plan your days, schedule work, track time, and review progress across projects, goals, and milestones. Daymark requires no account and keeps your workspace in your browser.

[Open the live application](https://99ms.github.io/Daymark-organiser/)

## Tasks and recurring work

Create, prioritize, tag, and categorize tasks. Quick Add understands inputs such as `Review notes tomorrow at 6pm high priority`. Tasks can stay unscheduled or have a date, time, and estimated duration. Recurring tasks support occurrence-only and future-series edits, plus Skip or Keep policies for missed dates. Each occurrence retains its own subtasks, completion, and timer history.

## Daily planning and workload

Day View opens in List mode by default. Switch to Timeline to schedule tasks in one or more blocks or add activities, breaks, and personal time. Block dates and durations are independent of task deadlines and estimates. Move, resize, duplicate, or delete blocks, and use the editor as a keyboard and touch alternative to dragging. Narrow or crowded schedules have a chronological agenda.

Set weekly availability with split working hours, non-working days, or unconfigured days. The planner shows overlaps, outside-hours work, remaining capacity, and overbooking. Week, Month, and Upcoming views provide longer planning horizons.

## Task timers and Focus Mode

Run one shared task timer across tabs. Start it from a task or a linked Timeline block, then pause, resume, or stop it from the task view or the global timer bar. Timeline and project details distinguish planned work from saved timer sessions.

Focus Mode offers 25-minute work and five-minute break presets. Choose an eligible task or open Focus from a linked block to record work on that task. Standalone countdowns are also available. Task-linked work is capped at the saved Focus deadline, breaks add no tracked work, and the next phase starts manually.

## Projects, goals, and milestones

- **Projects** group related tasks and show completion, estimated effort, planned work, recorded time, and upcoming milestone deadlines. Edit dates and lifecycle status, archive and restore, or delete the project while keeping associated tasks and their history.
- **Goals** support manual progress, completed-task count, long-term task completion percentage, tracked time, and completed milestones. Use daily, weekly, monthly, or long-term goals. Link tasks, projects, or recurring series explicitly and exclude individual tasks or occurrences. Existing goals stay manual until you change their tracking method.
- **Milestones** belong to a project or goal. Set optional deadlines, complete and reopen them manually, and reorder them with keyboard-accessible controls. Completion is independent of linked tasks and owner status.
- **Goal history** retains meaningful closed-period results, including the tracking configuration and target at the time. Browse prior results from the Goals view.
- **Notes** stay in the same local workspace.

## Overview and personalization

Arrange, resize, and hide Overview widgets. Track active projects, goals, upcoming work, and daily priorities. Top Priorities, Upcoming Schedule, and Overdue Tasks have independent priority filters. Today's Schedule stays hidden until you enable it. Choose Light, Dark, or AMOLED, or create a custom theme in Settings.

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

Daymark stores your workspace locally in your browser using IndexedDB v4. Tasks, notes, planner data, and preferences stay on the device. Browser storage is tied to the site and browser profile, so clearing site data or losing access to that profile can remove your workspace and local snapshots.

- **Back up regularly.** In **Settings → Data Resilience & Local Safety**, choose **Export Backup (JSON)** and copy the file somewhere safe. Exports include planner blocks, timer history, projects, goals, milestones, frozen progress, themes, and dashboard preferences. When a timer is running, the export includes a copy of elapsed work without stopping tracking.
- **Recover from a backup.** **Import Backup JSON** validates the file and replaces the workspace atomically. Daymark keeps five rolling local safety snapshots and saves the outgoing workspace before an import, reset, or snapshot restore. An imported or restored workspace starts without a running task timer or Focus session.

---

## 🏷️ Beta Status

This build is **v0.4.0-beta.1**, a beta prerelease. Hover over or keyboard-focus the sidebar **BETA** badge to see the full version. The [changelog](CHANGELOG.md#040-beta1---2026-12-05) covers changes since v0.3.0-beta.2, migration verification, and known limitations.

Cross-midnight plans require separate daily blocks. Standalone activity timers, habit and routine tracking, and PWA installation remain deferred.

---

## 📄 License

Daymark Organiser is licensed under the **MIT License**. See the [LICENSE](LICENSE) file for details.

