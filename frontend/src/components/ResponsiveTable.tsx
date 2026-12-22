import { useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * A data table that keeps its desktop layout from 768px up and turns each row into a labelled
 * record card on phones (see `.rtable` in index.css). Cell labels are copied from the header row,
 * so the table markup stays a plain <table>.
 */
export function ResponsiveTable({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const table = ref.current?.querySelector('table');
    if (!table) return;
    const labels = [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
    table.querySelectorAll('tbody tr').forEach((tr) => {
      [...tr.children].forEach((td, i) => {
        if (labels[i]) td.setAttribute('data-label', labels[i]);
      });
    });
  });
  return (
    <div ref={ref} className={`rtable card overflow-x-auto ${className}`}>
      {children}
    </div>
  );
}
