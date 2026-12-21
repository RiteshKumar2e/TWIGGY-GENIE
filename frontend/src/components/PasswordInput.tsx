import { forwardRef, useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  invalid?: boolean;
}

/**
 * Reusable password input with an independent show/hide visibility toggle.
 * - Hidden by default (type="password").
 * - Toggle uses type="button" so clicking it never submits the parent form.
 * - Fixed-size absolute button prevents layout shift when toggling.
 * - Never logs or exposes password values.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ className = '', invalid = false, disabled, ...props }, ref) {
    const [visible, setVisible] = useState(false);

    return (
      <div className="relative w-full">
        <input
          {...props}
          ref={ref}
          type={visible ? 'text' : 'password'}
          disabled={disabled}
          aria-invalid={invalid || props['aria-invalid'] || undefined}
          className={`input pr-11 ${
            invalid
              ? 'border-danger focus:border-danger focus:shadow-[0_0_0_3px_rgb(164_80_74/0.14)]'
              : ''
          } ${className}`}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          title={visible ? 'Hide password' : 'Show password'}
          className="absolute right-1.5 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-[5px] text-muted transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-45"
        >
          {visible ? (
            <EyeOff className="size-[17px]" strokeWidth={1.7} aria-hidden="true" />
          ) : (
            <Eye className="size-[17px]" strokeWidth={1.7} aria-hidden="true" />
          )}
        </button>
      </div>
    );
  },
);
