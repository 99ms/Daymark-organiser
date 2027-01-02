import React, { useRef, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { ViewMode } from '../types';
import {
  LayoutDashboard,
  Sun,
  CalendarDays,
  Columns3,
  Calendar,
  Inbox,
  FolderKanban,
  Target,
  FileText,
  BarChart3,
  BookOpen,
  LayoutTemplate,
  Archive,
  Settings,
  Plus,
  ChevronLeft,
  ChevronRight,
  Flame,
  Clock,
  ListChecks,
  X,
} from 'lucide-react';
import { isTaskOverdue } from '../utils/taskUtils';
import { format } from 'date-fns';
import { version } from '../../package.json';
import { useModalFocus } from '../utils/useModalFocus';

interface SidebarProps {
  onOpenNewTaskModal: () => void;
  mobile: boolean;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  menuButton: React.RefObject<HTMLButtonElement | null>;
}

export const Sidebar: React.FC<SidebarProps> = ({ onOpenNewTaskModal, mobile, drawerOpen, onCloseDrawer, menuButton }) => {
  const { currentView, setCurrentView, tasks, setSelectedDate, settings } = useOrganiser();
  const [compact, setCompact] = useState(false);
  const collapsed = !mobile && compact;
  const closeButton = useRef<HTMLButtonElement>(null);
  const drawer = useModalFocus<HTMLDivElement>({
    isOpen: drawerOpen, onClose: onCloseDrawer, initialFocusRef: closeButton, returnFocusRef: menuButton,
  });

  function selectView(view: ViewMode) {
    setCurrentView(view);
    if (view === 'today') setSelectedDate(todayStr);
    if (mobile) onCloseDrawer();
  }

  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const todayTasksCount = tasks.filter((t) => !t.archived && !t.completed && t.dueDate === todayStr).length;
  const overdueCount = tasks.filter((t) => !t.archived && isTaskOverdue(t)).length;
  const inboxCount = tasks.filter((t) => !t.archived && !t.completed && !t.dueDate).length;

  const navItems: { view: ViewMode; label: string; icon: React.ReactNode; badge?: number; badgeAlert?: boolean }[] = [
    { view: 'overview', label: 'Overview', icon: <LayoutDashboard size={18} /> },
    { view: 'today', label: 'Today', icon: <Sun size={18} />, badge: todayTasksCount },
    { view: 'upcoming', label: 'Upcoming', icon: <Clock size={18} /> },
    { view: 'day', label: 'Day View', icon: <CalendarDays size={18} /> },
    { view: 'week', label: 'Week View', icon: <Columns3 size={18} /> },
    { view: 'month', label: 'Month View', icon: <Calendar size={18} /> },
    { view: 'inbox', label: 'Quick Tasks', icon: <Inbox size={18} />, badge: inboxCount },
    { view: 'projects', label: 'Projects', icon: <FolderKanban size={18} /> },
    { view: 'goals', label: 'Goals', icon: <Target size={18} /> },
    { view: 'habits', label: 'Habits & Routines', icon: <ListChecks size={18} /> },
    { view: 'notes', label: 'Notes', icon: <FileText size={18} /> },
    { view: 'stats', label: 'Statistics', icon: <BarChart3 size={18} /> },
    { view: 'reviews', label: 'Reviews', icon: <BookOpen size={18} /> },
    { view: 'templates', label: 'Templates', icon: <LayoutTemplate size={18} /> },
    { view: 'archive', label: 'Archive', icon: <Archive size={18} /> },
  ];

  return (
    <>
      {mobile && <div className={`sidebar-backdrop ${drawerOpen ? 'show' : ''}`} aria-hidden="true" onClick={onCloseDrawer} />}
      <div id="app-navigation" ref={drawer} className={`sidebar ${collapsed ? 'collapsed' : ''} ${drawerOpen ? 'drawer-open' : ''}`}
        inert={mobile && !drawerOpen} role={drawerOpen ? 'dialog' : 'complementary'} aria-modal={drawerOpen || undefined}
        aria-label={drawerOpen ? 'Daymark menu' : undefined}>
        <div className="sidebar-header">
          {!collapsed && (
            <div className="sidebar-logo">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <span>Daymark</span>
                <span className="sidebar-beta" role="img" aria-label={`Daymark v${version}`} tabIndex={0}
                  style={{
                    fontSize: '0.68rem',
                    whiteSpace: 'nowrap',
                    fontWeight: 800,
                    letterSpacing: '0.05em',
                    padding: '0.15rem 0.45rem',
                    borderRadius: 'var(--radius-full)',
                    backgroundColor: 'var(--accent-light)',
                    color: 'var(--accent-primary)',
                    border: '1px solid var(--accent-primary)',
                  }}
                >
                  STABLE
                  <span className="sidebar-beta-version" aria-hidden="true">v{version}</span>
                </span>
              </div>
            </div>
          )}
          <button
            ref={closeButton}
            type="button"
            onClick={mobile ? onCloseDrawer : () => setCompact(!compact)}
            className="btn-icon sidebar-toggle-btn"
            aria-label={mobile ? 'Close menu' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {mobile ? <X size={20} /> : collapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          </button>
        </div>

        <div style={{ padding: collapsed ? '0.85rem 0.5rem' : '0.85rem' }}>
          <button
            onClick={() => {
              if (mobile) onCloseDrawer();
              onOpenNewTaskModal();
            }}
            className="btn btn-primary"
            style={{ width: '100%', padding: collapsed ? '0.55rem 0' : '0.55rem 1.1rem', justifyContent: 'center' }}
            title={settings.singleKeyShortcuts === false ? 'New Task' : 'New Task (N)'}
            aria-label="New Task"
          >
            <Plus size={18} style={{ flexShrink: 0 }} />
            {!collapsed && <span>New Task</span>}
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Daymark views">
          {!collapsed && overdueCount > 0 && (
            <button
              type="button"
              onClick={() => selectView('today')}
              className="nav-item"
              style={{
                width: '100%',
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                color: 'var(--danger-text)',
                cursor: 'pointer',
                fontWeight: 600,
                textAlign: 'left',
              }}
              aria-label={`View ${overdueCount} overdue tasks`}
            >
              <Flame size={18} />
              <span>Overdue Tasks</span>
              <span className="nav-badge alert">{overdueCount}</span>
            </button>
          )}

          {!collapsed && <div className="nav-section-title">Views</div>}

          {navItems.map((item) => (
            <button
              key={item.view}
              type="button"
              onClick={() => selectView(item.view)}
              className={`nav-item ${currentView === item.view ? 'active' : ''}`}
              title={item.label}
              aria-current={currentView === item.view ? 'page' : undefined}
            >
              {item.icon}
              {!collapsed && <span>{item.label}</span>}
              {!collapsed && item.badge !== undefined && item.badge > 0 && (
                <span className={`nav-badge ${item.badgeAlert ? 'alert' : ''}`}>{item.badge}</span>
              )}
            </button>
          ))}

          {!collapsed && <div className="nav-section-title" style={{ marginTop: '0.5rem' }}>Preferences</div>}
          <button
            type="button"
            onClick={() => selectView('settings')}
            className={`nav-item ${currentView === 'settings' ? 'active' : ''}`}
            title="Settings"
            aria-current={currentView === 'settings' ? 'page' : undefined}
          >
            <Settings size={18} />
            {!collapsed && <span>Settings</span>}
          </button>
        </nav>
      </div>
    </>
  );
};
