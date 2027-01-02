import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useModalFocus } from '../utils/useModalFocus';

export interface FormDialogProps {
  title: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (fields: FormData) => Promise<void>;
  children: ReactNode;
  className?: string;
  fieldsClassName?: string;
}

export function FormDialog({ title, submitLabel, onClose, onSubmit, children, className = '', fieldsClassName = '' }: FormDialogProps) {
  const id = useId();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const modal = useModalFocus({ isOpen: true, onClose: () => { if (!submitting.current) onClose(); } });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await onSubmit(new FormData(event.currentTarget));
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return <div className="modal-overlay">
    <div className={`modal-card management-modal ${className}`} ref={modal} tabIndex={-1}
      role="dialog" aria-modal="true" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <form className="management-form" onSubmit={submit} aria-busy={pending}>
        <fieldset disabled={pending} className={fieldsClassName}>{children}</fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="management-actions">
          <button type="button" className="btn btn-secondary" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </div>
  </div>;
}
