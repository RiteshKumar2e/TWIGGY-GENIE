import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Flame, Loader2 } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand text-surface hover:bg-brand-deep shadow-sm',
  secondary: 'bg-surface text-ink border border-line hover:border-ink-soft/40 hover:bg-subtle/60',
  ghost: 'text-ink-soft hover:bg-subtle',
  danger: 'bg-surface text-danger border border-danger/30 hover:bg-danger-soft',
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' | 'lg' }>(
  ({ variant = 'primary', loading, size = 'md', className = '', children, disabled, ...rest }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        size === 'sm' ? 'h-8 px-3 text-sm' : size === 'lg' ? 'h-12 px-6 text-base' : 'h-10 px-4 text-sm'
      } ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  ),
);
Button.displayName = 'Button';

export function Badge({ children, tone = 'neutral', className = '' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'danger' | 'warning' | 'brand'; className?: string }) {
  const tones = {
    neutral: 'bg-subtle text-ink-soft border-line',
    success: 'bg-success-soft text-success border-success/20',
    danger: 'bg-danger-soft text-danger border-danger/20',
    warning: 'bg-warning-soft text-warning border-warning/25',
    brand: 'bg-brand-soft text-brand border-brand/20',
  };
  return <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none ${tones[tone]} ${className}`}>{children}</span>;
}

/** Indian food-label convention: green square for veg, brown for egg, red for non-veg. */
export function VegMark({ type }: { type: string }) {
  const color = type === 'veg' ? 'border-success text-success' : type === 'egg' ? 'border-warning text-warning' : 'border-danger text-danger';
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return (
    <span title={label} aria-label={label} className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] ${color}`}>
      <span className={`size-1.5 rounded-full ${type === 'veg' ? 'bg-success' : type === 'egg' ? 'bg-warning' : 'bg-danger'}`} />
    </span>
  );
}

export function SpiceMeter({ level }: { level: number | null }) {
  if (level == null) return null;
  return (
    <span className="inline-flex items-center gap-0.5" title={`Spice level ${level} of 5`} aria-label={`Spice ${level} of 5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Flame key={i} className={`size-3 ${i < level ? 'text-danger' : 'text-sage'}`} strokeWidth={2.2} />
      ))}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted" role="status">
      <Loader2 className="size-4 animate-spin" /> {label ?? 'Loading…'}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      {icon && <div className="text-brand/70">{icon}</div>}
      <h3 className="text-xl text-ink">{title}</h3>
      {children && <div className="max-w-sm text-sm text-muted">{children}</div>}
      {action}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-sm text-danger">{children}</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-ink-soft">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}
