# Daymark Organiser

A minimal, local-first personal productivity organiser for planning your days, weeks, and months.

Daymark helps you plan, track, and accomplish your work without cognitive overload, complex cloud setups, user registration, or subscription lock-in.

🚀 **Live Demo**: [https://99ms.github.io/Daymark-organiser/](https://99ms.github.io/Daymark-organiser/)

---

## 📌 Overview

Daymark Organiser is designed around frictionless personal productivity:
- **Tasks**: Create, prioritize, categorize, tag, and schedule tasks with natural-language parsing.
- **Priorities**: Color-coded levels (Low, Medium, High, Critical) for clear visual hierarchy.
- **Planning Views**: Flexible time horizons across Day, Week, Month, and Upcoming schedules.
- **Projects**: Group related tasks with visual completion metrics.
- **Goals**: Set and manually track daily, weekly, and monthly targets.
- **Notes**: Write and edit notes in the workspace.
- **Recurring Tasks**: Edit an individual occurrence or the future series, choose how to handle missed dates, and keep each occurrence’s work history.
- **Focus Mode**: Distraction-free execution space with an integrated Pomodoro timer.
- **Customizable Overview**: Personalize your main dashboard with true drag-and-drop widgets.
- **Custom Themes**: Select built-in presets or create your own custom color themes with live preview.
- **Local Safety Snapshots**: Automatic rolling safety backups before database resets or imports.

**Local-First Privacy**: All your workspace data is persisted locally in your browser using **IndexedDB**. Daymark requires no user registration or external server setups.

---

## ✨ Key Features

### 📊 Customizable Overview Dashboard
- **Default Experience**: Clean 12-column desktop command center with completion progress, streak tracking, workload indicator, top priorities, and upcoming schedule.
- **Priority Filters**: Top Priorities and Upcoming Schedule default to High and Critical. Overdue Tasks defaults to all priorities. These filters are configurable per widget.
- **True Drag-and-Drop**: Reorder widgets freely across the grid with real-time IndexedDB layout persistence.
- **Widget Customization**: Resize widgets (1/4, 1/2, 3/4, Full width), hide unused widgets, or restore default layouts anytime.
- **Expanded Widget Library**: Choose from optional widgets, including:
  - *Quick Capture*, *Mini Calendar*, *Focus Session*, *Goal Progress*, *Task Breakdown*, *Productivity Trend*, *Recent Notes*, *Time Budget*, *Quick Tasks*, and *Days To*.

### 📅 Multi-Horizon Planning
- **Day View**: View tasks scheduled for a selected date and filter them by category.
- **Week View**: Seven-day view of scheduled tasks.
- **Month View**: Comprehensive monthly calendar overview.
- **Upcoming View**: Chronological schedule for future tasks and upcoming deadlines.

### 📝 Comprehensive Task Management
- **Progressive Disclosure**: Expand task cards to view subtasks, notes, tags, category badges, and project links.
- **Natural Language Parsing**: Quick Add parses inputs like `Review notes tomorrow at 6pm high priority` (`N` hotkey).
- **Top Priorities**: Pin critical daily deliverables to the top of your workspace.
- **Scheduling**: Leave tasks unscheduled in Quick Tasks or choose a specific date, daily recurrence, or a custom schedule. Due time and estimated duration are optional.
- **Recurrence**: Edit this occurrence or this and future occurrences, end a series, and choose Skip or Keep for missed dates. Occurrences retain independent completion and timer history.
- **Categories**: Tasks start uncategorized. Create a category while editing a task, and rename, recolor, or delete categories in Settings.

### 🎯 Projects, Goals & Notes
- **Projects**: Group related tasks with live completion progress.
- **Goals**: Independent target tracking for daily habits, weekly output, and monthly milestones.
- **Notes**: Create, edit, and delete notes in the workspace.

### ⏱️ Focus Mode & Pomodoro Timer
- Open Focus Mode with the hourglass icon. Use the 25-minute work and five-minute break presets on their own or select an eligible task.
- A selected task uses the shared task timer. Task cards show tracked time, estimates, and remaining time or overtime. Pause, resume, or stop from the task card or global timer bar. Reset from the task card and use Undo to restore its history.
- Timer and Focus state persist in IndexedDB across navigation and reload. Open tabs share one active task timer. When the browser returns after an expired phase, work is recorded only through its deadline. Start each new phase manually.

### 🎨 Themes & Customization
- **Built-in Presets**:
  - **Light Mode**: Clean daylight interface.
  - **Dark Mode**: Slate dark interface.
  - **AMOLED**: True-black (`#000000`) OLED theme for maximum contrast and battery saving.
- **Top-Right Theme Cycler**: Instantly cycle between Light → Dark → AMOLED presets.
- **Theme Creator & Editor**: Create, edit, rename, duplicate, and delete custom themes under **Settings → Appearance & Custom Themes**. Includes live DOM preview and WCAG contrast warning indicators.

### 🔐 Local-First & Data Resilience
- **IndexedDB Persistence**: All workspace data remains on your device.
- **Automatic Safety Snapshots**: Rolling 5-snapshot safety net automatically created before database resets or backup imports.
- **JSON Export & Import**: Export your complete workspace state (including custom themes and overview layout) for off-device protection.

### 📱 Responsive Design & Accessibility
- **Fluid Layouts**: Responsive desktop, tablet, and mobile layouts with off-canvas drawer navigation.
- **Accessibility**: Explicit `aria-label` attributes on icon controls, accessible contrast warnings, keyboard navigation, and visible focus indicators.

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
├── types/          # TypeScript domain models (Task, Priority, Category, Project, Goal, Note, ThemeTokens)
├── utils/          # Timer coordination, Focus workflow, scheduling, parsing, and themes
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

Daymark stores all user data **locally in your browser** via IndexedDB (schema v3). No personal data, tasks, or notes are transmitted to any remote servers.

- **No User Account Required**: Use Daymark immediately without creating an account or logging in.
- **Local Safety Snapshots**: Daymark keeps five rolling snapshots. Import, reset, and snapshot restore save the outgoing workspace before replacement commits.
- **Exporting Backups**: In Settings, find **Data Resilience & Local Safety** and choose **Export Backup (JSON)**. The export includes recurring series, occurrence history, finalized timer sessions, and a copy of elapsed work at export time. Tracking continues after export.
- **Restoring Backups**: **Import Backup JSON** replaces the workspace in one transaction. Empty collections stay empty, and the restored workspace starts with no active timer or Focus session.
- **Data Protection Warning**: Clearing this site's IndexedDB data removes the workspace and local safety snapshots. Users should periodically export JSON backups for long-term protection.

---

## 🏷️ Beta Status

This build is **v0.3.0-beta.2**, a beta prerelease. Hover over or keyboard-focus the sidebar **BETA** badge to see the full version. See the [changelog](CHANGELOG.md#030-beta2---2026-12-04) for the changes since v0.3.0-beta.1.

The v2 migration was exercised with a representative browser fixture. A native upgrade from the older deployed bundle and real foreground recovery after a missed notification remain unverified. See the release changelog for the full beta testing limitations and deferred features.

---

## 📄 License

Daymark Organiser is licensed under the **MIT License**. See the [LICENSE](LICENSE) file for details.

