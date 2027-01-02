import React, { useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { Plus, Zap } from 'lucide-react';

interface QuickAddBarProps {
  defaultDueDate?: string;
  placeholder?: string;
}

export const QuickAddBar: React.FC<QuickAddBarProps> = ({
  defaultDueDate,
  placeholder = 'Quick add: "Finish presentation tomorrow at 4pm high priority"',
}) => {
  const { quickAddTask } = useOrganiser();
  const [input, setInput] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;

    await quickAddTask(input.trim(), defaultDueDate);
    setInput('');
  };

  return (
    <form
      onSubmit={handleSubmit}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.85rem',
        backgroundColor: 'var(--bg-card)',
        border: '1px solid var(--border-color)',
        borderRadius: 'var(--radius-md)',
        padding: '0.65rem 1rem',
        boxShadow: 'var(--shadow-sm)',
        marginBottom: '1.5rem',
      }}
    >
      <Zap size={20} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
      <input
        type="text"
        aria-label="Quick add a task"
        placeholder={placeholder}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        style={{
          flex: 1,
          minWidth: 0,
          border: 'none',
          backgroundColor: 'transparent',
          padding: '0.4rem 0',
          fontSize: 'var(--font-base)',
          boxShadow: 'none',
        }}
      />
      <button type="submit" className="btn btn-primary" style={{ padding: '0.55rem 1.1rem' }}>
        <Plus size={18} /> Add
      </button>
    </form>
  );
};
