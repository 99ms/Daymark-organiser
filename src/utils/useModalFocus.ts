import { useEffect, useEffectEvent, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'button:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable]',
  '[tabindex]:not([tabindex^="-"])',
].join(', ');

interface UseModalFocusOptions {
  isOpen: boolean;
  onClose: () => void;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  inertBackground?: boolean;
}

export function useModalFocus<T extends HTMLElement = HTMLDivElement>({
  isOpen, onClose, initialFocusRef, returnFocusRef, inertBackground,
}: UseModalFocusOptions) {
  const modalRef = useRef<T>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const closeModal = useEffectEvent(onClose);

  useEffect(() => {
    if (isOpen) {
      // 1. Remember triggering element to restore focus when modal closes
      triggerRef.current = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      const overlay = modalRef.current?.parentElement;
      const background = inertBackground && overlay?.parentElement
        ? Array.from(overlay.parentElement.children).filter(
          (element): element is HTMLElement => element instanceof HTMLElement && element !== overlay && !element.inert,
        )
        : [];
      background.forEach(element => { element.inert = true; });

      // 2. Set initial focus after DOM render
      const focusTimer = window.setTimeout(() => {
        if (initialFocusRef && initialFocusRef.current) {
          initialFocusRef.current.focus();
        } else if (modalRef.current) {
          const focusable = modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
          if (focusable.length > 0) {
            focusable[0].focus();
          } else {
            modalRef.current.focus();
          }
        }
      }, 0);

      // 3. Focus trapping and Escape key listener
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeModal();
          return;
        }

        if (e.key === 'Tab') {
          if (!modalRef.current) return;
          const focusable = Array.from(
            modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
          ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);

          if (focusable.length === 0) {
            e.preventDefault();
            return;
          }

          const first = focusable[0];
          const last = focusable[focusable.length - 1];

          if (e.shiftKey) {
            if (document.activeElement === first || !modalRef.current.contains(document.activeElement)) {
              e.preventDefault();
              last.focus();
            }
          } else {
            if (document.activeElement === last || !modalRef.current.contains(document.activeElement)) {
              e.preventDefault();
              first.focus();
            }
          }
        }
      };

      document.addEventListener('keydown', handleKeyDown, true);

      return () => {
        clearTimeout(focusTimer);
        document.removeEventListener('keydown', handleKeyDown, true);
        background.forEach(element => { element.inert = false; });

        // 4. Restore focus on close if trigger element is still connected
        if (triggerRef.current && document.body.contains(triggerRef.current)) {
          triggerRef.current.focus();
        }
      };
    }
  }, [isOpen, initialFocusRef, returnFocusRef, inertBackground]);

  return modalRef;
}
