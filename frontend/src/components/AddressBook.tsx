import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Home, MapPin, Pencil, Phone, Plus, StickyNote, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk } from '../lib/queries';
import { CITIES } from '../lib/format';
import { ADDRESS_LABEL } from '../lib/payments';
import type { AddressBook as Book, AddressLabel, SavedAddress } from '../lib/types';
import { Button, ErrorNote, Field } from './ui';

export const addressKey = ['addresses'] as const;

const LABEL_ICON = { home: Home, work: Briefcase, other: MapPin } as const;

type Draft = { label: AddressLabel; recipient_name: string; phone: string; address_line: string; city: string; instructions: string };
const emptyDraft = (city?: string | null, name?: string | null, line?: string | null): Draft => ({
  label: 'home', recipient_name: name ?? '', phone: '', address_line: line ?? '', city: city && CITIES.includes(city) ? city : CITIES[0]!, instructions: '',
});
const draftOf = (a: SavedAddress): Draft => ({
  label: a.label, recipient_name: a.recipient_name, phone: a.phone ?? '', address_line: a.address_line, city: a.city, instructions: a.instructions ?? '',
});

export function useAddressBook() {
  return useQuery({ queryKey: addressKey, queryFn: () => api<Book>('/api/addresses') });
}

/**
 * Saved addresses for checkout: pick one, add one, edit one. Selecting or editing the address in
 * use changes the cart on the server, so the cart and the order preview are refreshed after it.
 */
export function AddressBook({ disabled }: { disabled?: boolean }) {
  const qc = useQueryClient();
  const book = useAddressBook();
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [showAll, setShowAll] = useState(false);

  const afterChange = (b: Book) => {
    qc.setQueryData(addressKey, b);
    void qc.invalidateQueries({ queryKey: qk.cart });
    void qc.invalidateQueries({ queryKey: qk.profile });
  };
  const select = useMutation({ mutationFn: (id: string) => api<Book>(`/api/addresses/${id}/select`, { method: 'POST' }), onSuccess: afterChange });
  const remove = useMutation({ mutationFn: (id: string) => api<Book>(`/api/addresses/${id}`, { method: 'DELETE' }), onSuccess: afterChange });
  const save = useMutation({
    mutationFn: ({ id, draft }: { id: string | null; draft: Draft }) => {
      const body = {
        label: draft.label, recipient_name: draft.recipient_name, phone: draft.phone.trim() || null,
        address_line: draft.address_line, city: draft.city, instructions: draft.instructions.trim() || null,
      };
      return id
        ? api<Book>(`/api/addresses/${id}`, { method: 'PUT', json: body })
        : api<Book>('/api/addresses', { method: 'POST', json: { ...body, select: true } });
    },
    onSuccess: (b) => {
      afterChange(b);
      setEditing(null);
    },
  });

  if (book.isLoading) return <div className="h-24 animate-pulse rounded-xl bg-subtle" />;
  if (book.error || !book.data) return <ErrorNote>{errorMessage(book.error)}</ErrorNote>;
  const { addresses, profile_address } = book.data;
  const selected = addresses.find((a) => a.selected) ?? null;
  const busy = disabled || select.isPending || remove.isPending;
  const mutationError = select.error ?? remove.error;

  if (editing) {
    const d = editing.draft;
    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setEditing({ ...editing, draft: { ...d, [k]: v } });
    const submit = (e: FormEvent) => {
      e.preventDefault();
      save.mutate(editing);
    };
    return (
      <form onSubmit={submit} className="space-y-4">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Address type">
          {(Object.keys(ADDRESS_LABEL) as AddressLabel[]).map((l) => {
            const Icon = LABEL_ICON[l];
            return (
              <button key={l} type="button" role="radio" aria-checked={d.label === l} onClick={() => set('label', l)}
                className={`inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm transition-colors ${d.label === l ? 'border-brand bg-brand-soft text-ink' : 'border-line text-ink-soft hover:border-sage'}`}>
                <Icon className="size-4" />{ADDRESS_LABEL[l]}
              </button>
            );
          })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Recipient name"><input className="input" required maxLength={80} autoComplete="name" value={d.recipient_name} onChange={(e) => set('recipient_name', e.target.value)} /></Field>
          <Field label="Phone" hint="Optional. Shown to the rider in a real delivery."><input className="input" type="tel" inputMode="tel" autoComplete="tel" maxLength={20} pattern="\+?[0-9][0-9 \-]{6,18}" value={d.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
        </div>
        <Field label="Address"><input className="input" required minLength={5} maxLength={300} autoComplete="street-address" placeholder="Flat, building, street, area" value={d.address_line} onChange={(e) => set('address_line', e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City"><select className="input" value={d.city} onChange={(e) => set('city', e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Delivery instructions" hint="Optional"><input className="input" maxLength={200} placeholder="e.g. Ring the bell once" value={d.instructions} onChange={(e) => set('instructions', e.target.value)} /></Field>
        </div>
        {save.error && <ErrorNote>{errorMessage(save.error)}</ErrorNote>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={save.isPending}>{editing.id ? 'Save changes' : 'Save and deliver here'}</Button>
          <Button type="button" variant="ghost" onClick={() => { save.reset(); setEditing(null); }}>Cancel</Button>
        </div>
      </form>
    );
  }

  const others = addresses.filter((a) => !a.selected);
  return (
    <div className="space-y-3">
      {selected ? (
        <AddressCard a={selected} active onEdit={() => setEditing({ id: selected.address_id, draft: draftOf(selected) })} />
      ) : (
        <div className="rounded-xl border border-dashed border-sage bg-surface p-4 text-sm">
          {profile_address?.city ? (
            <>
              <div className="font-medium text-ink">{profile_address.address_line || profile_address.city}</div>
              <div className="text-xs text-muted">{profile_address.city} · from your profile, without recipient details</div>
            </>
          ) : (
            <div className="text-muted">No delivery address yet.</div>
          )}
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => setEditing({ id: null, draft: emptyDraft(profile_address?.city, profile_address?.recipient_name, profile_address?.address_line) })}>
            <Plus className="size-4" />Add full address
          </Button>
        </div>
      )}

      {others.length > 0 && (
        <div>
          <button type="button" className="text-sm font-medium text-brand hover:text-brand-deep" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
            {showAll ? 'Hide other addresses' : `Deliver somewhere else (${others.length} saved)`}
          </button>
          {showAll && (
            <ul className="mt-3 space-y-2">
              {others.map((a) => (
                <li key={a.address_id}>
                  <AddressCard
                    a={a}
                    busy={busy}
                    onSelect={() => select.mutate(a.address_id)}
                    onEdit={() => setEditing({ id: a.address_id, draft: draftOf(a) })}
                    onDelete={() => { if (window.confirm(`Remove the ${ADDRESS_LABEL[a.label].toLowerCase()} address?`)) remove.mutate(a.address_id); }}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {mutationError && <ErrorNote>{errorMessage(mutationError)}</ErrorNote>}
      {(selected || others.length > 0) && (
        <Button size="sm" variant="ghost" onClick={() => setEditing({ id: null, draft: emptyDraft(selected?.city, selected?.recipient_name) })}>
          <Plus className="size-4" />Add a new address
        </Button>
      )}
    </div>
  );
}

function AddressCard({ a, active, busy, onSelect, onEdit, onDelete }: { a: SavedAddress; active?: boolean; busy?: boolean; onSelect?: () => void; onEdit: () => void; onDelete?: () => void }) {
  const Icon = LABEL_ICON[a.label];
  return (
    <div className={`flex gap-3 rounded-xl border p-4 ${active ? 'border-brand bg-brand-soft/60' : 'border-line bg-surface'}`}>
      <span className={`grid size-9 shrink-0 place-items-center rounded-full ${active ? 'bg-brand text-surface' : 'bg-subtle text-ink-soft'}`}><Icon className="size-4" /></span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="font-semibold text-ink">{ADDRESS_LABEL[a.label]}</span>
          {active && <span className="text-xs font-medium text-brand">Delivering here</span>}
        </div>
        <div className="mt-0.5 text-ink-soft">{a.address_line}, {a.city}</div>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
          <span>{a.recipient_name}</span>
          {a.phone && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{a.phone}</span>}
          {a.instructions && <span className="inline-flex items-center gap-1"><StickyNote className="size-3" />{a.instructions}</span>}
        </div>
        {onSelect && <Button size="sm" variant="secondary" className="mt-3" disabled={busy} onClick={onSelect}>Deliver here</Button>}
      </div>
      <div className="flex shrink-0 flex-col gap-1">
        <button type="button" onClick={onEdit} aria-label={`Edit ${ADDRESS_LABEL[a.label]} address`} className="grid size-9 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-ink"><Pencil className="size-4" /></button>
        {onDelete && <button type="button" onClick={onDelete} disabled={busy} aria-label={`Remove ${ADDRESS_LABEL[a.label]} address`} className="grid size-9 place-items-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-40"><Trash2 className="size-4" /></button>}
      </div>
    </div>
  );
}
