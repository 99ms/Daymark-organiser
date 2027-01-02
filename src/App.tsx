import React, { Component, Suspense, lazy, useState, useEffect, useRef } from 'react';
import { OrganiserProvider } from './context/OrganiserContext';
import { useOrganiser } from './context/useOrganiser';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { GlobalTimerIndicator } from './components/GlobalTimerIndicator';
import { ToastContainer } from './components/ToastContainer';
import { TaskEditorModal } from './components/TaskEditorModal';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { PlatformNotice } from './components/PlatformStatus';
import type { Task } from './types';
import type { ReviewKey } from './types/reviews';
import { format } from 'date-fns';

// View Imports
import { WeekView } from './views/WeekView';
import { MonthView } from './views/MonthView';
import { UpcomingView } from './views/UpcomingView';
import { InboxView } from './views/InboxView';
import { NotesView } from './views/NotesView';
import { FocusView } from './views/FocusView';
import { ArchiveView } from './views/ArchiveView';

const DayView = lazy(() => import('./views/DayView').then(({ DayView }) => ({ default: DayView })));
const OverviewView = lazy(() => import('./views/OverviewView').then(({ OverviewView }) => ({ default: OverviewView })));
const ProjectsView = lazy(() => import('./views/ProjectsView').then(({ ProjectsView }) => ({ default: ProjectsView })));
const GoalsView = lazy(() => import('./views/GoalsView').then(({ GoalsView }) => ({ default: GoalsView })));
const HabitsView = lazy(() => import('./views/HabitsView').then(({ HabitsView }) => ({ default: HabitsView })));
const StatsView = lazy(() => import('./views/StatsView').then(({ StatsView }) => ({ default: StatsView })));
const ReviewsView = lazy(() => import('./views/ReviewsView').then(({ ReviewsView }) => ({ default: ReviewsView })));
const TemplatesView = lazy(() => import('./views/TemplatesView'));
const ReminderMonitor = lazy(() => import('./components/ReminderMonitor'));
const SettingsView = lazy(() => import('./views/SettingsView').then(({ SettingsView }) => ({ default: SettingsView })));
const mobileQuery = '(max-width: 768px)';

class ViewBoundary extends Component<{ children: React.ReactNode; onLeave: () => void; fallback?: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return <section className="view-feedback">
      <p role="alert">Daymark could not open this view.</p>
      <div className="management-actions">
        <button type="button" className="btn btn-secondary" onClick={this.props.onLeave}>Back to Overview</button>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload Daymark</button>
      </div>
    </section>;
  }
}

const AppContent: React.FC = () => {
  const { currentView, setCurrentView, setSelectedDate, loading, databaseNotice, settings } = useOrganiser();

  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState<boolean>(false);
  const [taskModalDefaultDate, setTaskModalDefaultDate] = useState<string | undefined>(undefined);
  const [taskModalDefaultTitle, setTaskModalDefaultTitle] = useState<string>();
  const [reviewTarget, setReviewTarget] = useState<ReviewKey>();

  const [isShortcutsOpen, setIsShortcutsOpen] = useState<boolean>(false);
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileQuery).matches);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const taskReturnFocus = useRef<HTMLElement | null>(null);
  const drawerOpen = mobile && menuOpen;

  useEffect(() => {
    const query = window.matchMedia(mobileQuery);
    const syncLayout = () => {
      setMobile(query.matches);
      if (!query.matches) setMenuOpen(false);
    };
    query.addEventListener('change', syncLayout);
    syncLayout();
    return () => query.removeEventListener('change', syncLayout);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;

      // If a modal is open, let the modal trap handle focus/escape and prevent background navigation shortcuts
      if (isTaskModalOpen || isShortcutsOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) {
        if (e.key === 'Escape') {
          setIsTaskModalOpen(false);
          setIsShortcutsOpen(false);
        }
        return;
      }

      const target = e.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const searchInput = document.querySelector('.header-search input') as HTMLInputElement;
        if (searchInput) searchInput.focus();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || settings.singleKeyShortcuts === false) return;

      switch (e.key.toLowerCase()) {
        case 'n':
          e.preventDefault();
          taskReturnFocus.current = null;
          setEditingTask(null);
          setTaskModalDefaultDate(undefined);
          setTaskModalDefaultTitle(undefined);
          setIsTaskModalOpen(true);
          break;
        case 't':
          e.preventDefault();
          setSelectedDate(format(new Date(), 'yyyy-MM-dd'));
          break;
        case 'd':
          e.preventDefault();
          setCurrentView('day');
          break;
        case 'w':
          e.preventDefault();
          setCurrentView('week');
          break;
        case 'm':
          e.preventDefault();
          setCurrentView('month');
          break;
        case 'p':
          e.preventDefault();
          setCurrentView('projects');
          break;
        case 'f':
          e.preventDefault();
          setCurrentView('focus');
          break;
        case '?':
          e.preventDefault();
          setIsShortcutsOpen(true);
          break;
        case 'escape':
          setIsTaskModalOpen(false);
          setIsShortcutsOpen(false);
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setCurrentView, setSelectedDate, isTaskModalOpen, isShortcutsOpen, settings.singleKeyShortcuts]);

  const handleOpenNewTask = (dateStr?: string, title?: string) => {
    taskReturnFocus.current = drawerOpen ? menuButton.current : null;
    setEditingTask(null);
    setTaskModalDefaultDate(dateStr);
    setTaskModalDefaultTitle(title);
    setIsTaskModalOpen(true);
  };

  const handleEditTask = (task: Task) => {
    taskReturnFocus.current = null;
    setEditingTask(task);
    setIsTaskModalOpen(true);
  };

  useEffect(() => {
    if (currentView !== 'reviews' && reviewTarget) setReviewTarget(undefined);
  }, [currentView, reviewTarget]);

  if (loading || databaseNotice) {
    return (
      <div
        style={{
          display: 'flex',
          height: '100vh',
          width: '100vw',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          fontSize: '1.2rem',
          fontWeight: 600,
        }}
      >
        <span role="status">{databaseNotice || 'Loading your productivity hub...'}</span>
      </div>
    );
  }

  return (
    <>
      <div className="app-container">
        <Sidebar mobile={mobile} drawerOpen={drawerOpen} onCloseDrawer={() => setMenuOpen(false)} menuButton={menuButton}
          onOpenNewTaskModal={() => handleOpenNewTask()} />

        <div className="main-layout" inert={drawerOpen}>
          <a className="skip-to-content" href="#daymark-main">Skip to content</a>
          <Header onOpenShortcutsModal={() => setIsShortcutsOpen(true)}
            onOpenNavigation={() => setMenuOpen(true)} navigationOpen={drawerOpen} menuButton={menuButton} />
          <PlatformNotice />
          <GlobalTimerIndicator />
          {settings.notificationsEnabled && <ViewBoundary onLeave={() => setCurrentView('overview')}
            fallback={<p className="view-feedback" role="alert">Reminders could not load. Reload Daymark to retry.</p>}>
            <Suspense fallback={null}><ReminderMonitor openTask={handleEditTask} /></Suspense>
          </ViewBoundary>}

          <main id="daymark-main" className="main-content" tabIndex={-1}>
            <ViewBoundary key={currentView} onLeave={() => setCurrentView('overview')}>
              <Suspense fallback={<p className="view-feedback" role="status">Loading view…</p>}>
                {currentView === 'overview' && <OverviewView onEditTask={handleEditTask}
                  onOpenReview={(key) => { setReviewTarget(key); setCurrentView('reviews'); }} />}
                {currentView === 'today' && <DayView onEditTask={handleEditTask} />}
                {currentView === 'day' && <DayView onEditTask={handleEditTask} />}
                {currentView === 'week' && (
                  <WeekView
                    onEditTask={handleEditTask}
                    onOpenNewTaskModalForDate={(d) => handleOpenNewTask(d)}
                  />
                )}
                {currentView === 'month' && <MonthView />}
                {currentView === 'upcoming' && <UpcomingView onEditTask={handleEditTask} />}
                {currentView === 'inbox' && <InboxView onEditTask={handleEditTask} />}
                {currentView === 'projects' && <ProjectsView onEditTask={handleEditTask} />}
                {currentView === 'goals' && <GoalsView />}
                {currentView === 'habits' && <HabitsView />}
                {currentView === 'notes' && <NotesView />}
                {currentView === 'stats' && <StatsView />}
                {currentView === 'reviews' && <ReviewsView initialKey={reviewTarget}
                  onOpenTask={(title, date) => handleOpenNewTask(date, title)} />}
                {currentView === 'templates' && <TemplatesView />}
                {currentView === 'focus' && <FocusView />}
                {currentView === 'archive' && <ArchiveView onEditTask={handleEditTask} />}
                {currentView === 'settings' && <SettingsView />}
              </Suspense>
            </ViewBoundary>
          </main>
        </div>

        <ToastContainer inert={drawerOpen} />
      </div>

      <TaskEditorModal
        task={editingTask}
        isOpen={isTaskModalOpen}
        onClose={() => setIsTaskModalOpen(false)}
        defaultDate={taskModalDefaultDate}
        defaultTitle={taskModalDefaultTitle}
        returnFocusRef={taskReturnFocus}
      />

      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />
    </>
  );
};

export function App() {
  return (
    <OrganiserProvider>
      <AppContent />
    </OrganiserProvider>
  );
}

export default App;
