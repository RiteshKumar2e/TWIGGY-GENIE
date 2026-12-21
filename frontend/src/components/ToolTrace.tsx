import { useState } from 'react';
import { Ban, CheckCircle2, ChevronDown, CircleDashed, Hourglass, XCircle } from 'lucide-react';
import type { ToolTrace as Trace } from '../lib/types';
import { TOOL_LABEL } from '../lib/format';

const ICON = {
  running: <CircleDashed className="size-3.5 text-warning" />,
  completed: <CheckCircle2 className="size-3.5 text-success" />,
  awaiting_confirmation: <Hourglass className="size-3.5 text-brand" />,
  failed: <XCircle className="size-3.5 text-danger" />,
  blocked: <Ban className="size-3.5 text-danger" />,
};
const STATUS_TEXT = { running: 'Running', completed: 'Completed', awaiting_confirmation: 'Awaiting confirmation', failed: 'Rejected', blocked: 'Blocked by Twiggy' };

/** Readable MCP tool trace: which tool ran, with a short input/output summary (no secrets). */
export function ToolTrace({ traces, defaultOpen }: { traces: Trace[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  if (!traces.length) return null;
  const running = traces.some((t) => t.status === 'running');
  return (
    <div className="rounded-md border border-line bg-surface text-xs">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-ink-soft" aria-expanded={open}>
        <span className="text-[11px] font-medium text-muted">Tools</span>
        <span className="flex-1">{running ? 'Working…' : `${traces.length} tool call${traces.length > 1 ? 's' : ''}`}</span>
        <span className="flex -space-x-0.5">{traces.slice(-5).map((t) => <span key={t.id}>{ICON[t.status]}</span>)}</span>
        <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ol className="space-y-1.5 border-t border-line px-3 py-2">
          {traces.map((t, n) => (
            <li key={t.id} className="flex gap-2">
              <span className="w-4 pt-px text-right text-[10px] tabular-nums text-muted">{n + 1}</span>
              <span className="mt-0.5">{ICON[t.status]}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <code className="font-mono text-[11px] text-ink">{t.name}</code>
                  <span className="text-muted">{STATUS_TEXT[t.status]}</span>
                </div>
                {t.input && <div className="truncate text-muted" title={t.input}>in: {t.input}</div>}
                {t.output && <div className="text-ink-soft">out: {t.output}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {!open && running && <div className="border-t border-line px-3 py-1.5 text-muted">{TOOL_LABEL[traces.at(-1)!.name] ?? traces.at(-1)!.name}…</div>}
    </div>
  );
}
