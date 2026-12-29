import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';

// ---------------------------------------------------------------- buttons
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-signal text-bg hover:brightness-110 disabled:bg-raised disabled:text-ink-faint font-semibold',
  secondary: 'bg-raised text-ink border border-line-strong hover:border-ink-faint disabled:text-ink-faint disabled:border-line',
  ghost: 'text-ink-soft hover:text-ink hover:bg-raised disabled:text-ink-faint',
  danger: 'bg-danger-dim text-danger border border-danger/40 hover:border-danger disabled:opacity-50',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  busy?: boolean;
  icon?: ReactNode;
  size?: 'sm' | 'md';
}

export function Button({ variant = 'secondary', busy, icon, size = 'md', className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-md transition-colors duration-150 whitespace-nowrap ${
        size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-10 px-4 text-sm'
      } ${VARIANTS[variant]} ${className}`}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      {...rest}
      aria-label={label}
      title={label}
      className={`inline-flex size-9 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-raised hover:text-ink disabled:text-ink-faint/60 ${className}`}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- display
type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info';
const TONES: Record<Tone, string> = {
  neutral: 'bg-raised text-ink-soft border-line',
  ok: 'bg-signal-dim text-signal border-signal/30',
  warn: 'bg-amber-dim text-amber border-amber/30',
  bad: 'bg-danger-dim text-danger border-danger/30',
  info: 'bg-[#10233a] text-info border-info/30',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

export function Panel({
  title,
  action,
  children,
  className = '',
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-line bg-surface ${className}`}>
      {(title || action) && (
        <header className="flex min-h-12 items-center justify-between gap-3 border-b border-line px-4 py-2">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function ProgressBar({
  value,
  label,
  tone = 'ok',
  indeterminate,
}: {
  value: number;
  label: string;
  tone?: 'ok' | 'warn' | 'bad';
  indeterminate?: boolean;
}) {
  const color = tone === 'ok' ? 'bg-signal' : tone === 'warn' ? 'bg-amber' : 'bg-danger';
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(pct)}
      className="relative h-2 w-full overflow-hidden rounded-full bg-raised"
    >
      {indeterminate ? (
        <div className={`ck-indeterminate absolute inset-y-0 w-1/4 rounded-full ${color}`} />
      ) : (
        <div className={`h-full rounded-full transition-[width] duration-300 ${color}`} style={{ width: `${pct}%` }} />
      )}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <div className="text-ink-faint" aria-hidden>{icon}</div>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      {children && <p className="max-w-md text-sm text-ink-soft">{children}</p>}
      {action}
    </div>
  );
}

export function Notice({ tone = 'info', title, children, action }: { tone?: Tone; title?: string; children: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'neutral' || tone === 'info' ? Info : AlertTriangle;
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${TONES[tone]}`}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        {title && <p className="font-semibold">{title}</p>}
        <div className="text-ink-soft [&_strong]:text-ink">{children}</div>
      </div>
      {action}
    </div>
  );
}

// ------------------------------------------------------------------ forms
export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-ink-soft">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-xs text-ink-faint">{hint}</p>}
    </div>
  );
}

const inputCls =
  'h-10 w-full rounded-md border border-line-strong bg-bg px-3 text-sm text-ink placeholder:text-ink-faint focus:border-signal disabled:opacity-60';

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return <input {...props} className={`${inputCls} ${props.className ?? ''}`} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputCls} ${props.className ?? ''}`} />;
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  disabled,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="text-xs font-medium text-ink-soft">
          {label}
        </label>
        <output htmlFor={id} className="font-mono text-xs text-ink">
          {format ? format(value) : value}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 w-full"
      />
      {hint && <p className="text-xs text-ink-faint">{hint}</p>}
    </div>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-4 accent-[var(--color-signal)]"
      />
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="block text-sm text-ink">{label}</span>
        {hint && <span className="block text-xs text-ink-faint">{hint}</span>}
      </label>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex w-full rounded-md border border-line-strong bg-bg p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={`h-8 flex-1 whitespace-nowrap rounded px-2 text-xs font-medium transition-colors ${
            value === o.value ? 'bg-raised text-ink shadow-sm' : 'text-ink-faint hover:text-ink-soft'
          } disabled:opacity-40`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ toast
interface ToastItem {
  id: number;
  tone: 'ok' | 'bad';
  text: string;
}
const ToastCtx = createContext<{ success: (t: string) => void; error: (t: string) => void }>({
  success: () => undefined,
  error: () => undefined,
});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((tone: 'ok' | 'bad', text: string) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s.slice(-3), { id, tone, text }]);
    setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), tone === 'bad' ? 8000 : 4000);
  }, []);
  const api = useMemo(() => ({ success: (t: string) => push('ok', t), error: (t: string) => push('bad', t) }), [push]);
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'bad' ? 'alert' : 'status'}
            className={`ck-toast pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm shadow-xl ${
              t.tone === 'ok' ? 'border-signal/40 bg-surface text-ink' : 'border-danger/50 bg-surface text-ink'
            }`}
          >
            {t.tone === 'ok' ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-signal" aria-hidden />
            ) : (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            )}
            <span className="min-w-0 flex-1">{t.text}</span>
            <button aria-label="Dismiss" className="text-ink-faint hover:text-ink" onClick={() => setItems((s) => s.filter((x) => x.id !== t.id))}>
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        } catch {
          toast.error('Copying is blocked by the browser. Select the text and copy it manually.');
        }
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}
