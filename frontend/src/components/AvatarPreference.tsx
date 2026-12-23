import { useMutation, useQueryClient } from '@tanstack/react-query';
import { House } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { qk, useProfile } from '../lib/queries';
import { AVATAR_LABEL, suggestAvatarFromName } from '../lib/receiver';
import type { AvatarPreference, Profile } from '../lib/types';
import { Button, ErrorNote } from './ui';

const CHOICES: AvatarPreference[] = ['neutral', 'male', 'female'];

function useSaveAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: AvatarPreference | null) => api<Profile>('/api/me', { method: 'PATCH', json: { avatar_preference: v } }),
    onSuccess: (p) => qc.setQueryData(qk.profile, p),
  });
}

/**
 * Who comes out of the house to take the order on the delivery map. Saved only when the customer
 * picks it; a first name may offer a suggestion, which still needs a click to confirm.
 */
export function AvatarPreferenceCard() {
  const profile = useProfile();
  const save = useSaveAvatar();
  const current = profile.data?.avatar_preference ?? null;
  const suggestion = current === null ? suggestAvatarFromName(profile.data?.name) : null;
  return (
    <div className="card space-y-3 p-5">
      <h2 className="text-xl text-ink">At your door</h2>
      <p className="text-sm text-muted">
        On the delivery map, someone walks out of your house to take the order. Choose who. Until you do, it is a neutral figure; we never guess from your name.
      </p>
      <div role="radiogroup" aria-label="Who comes out to take the order" className="grid grid-cols-3 gap-2">
        {CHOICES.map((c) => {
          const on = (current ?? 'neutral') === c;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={save.isPending}
              onClick={() => save.mutate(c)}
              className={`rounded-lg border px-3 py-2 text-sm ${on ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-soft hover:bg-subtle'}`}
            >
              {AVATAR_LABEL[c]}
            </button>
          );
        })}
      </div>
      {current === null && <p className="text-xs text-muted">Not chosen yet: neutral figure.</p>}
      {suggestion && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-subtle/50 p-2.5 text-sm">
          <span className="flex-1 text-ink-soft">Suggested from your name: <strong className="text-ink">{AVATAR_LABEL[suggestion]}</strong>. Use it?</span>
          <Button size="sm" variant="secondary" loading={save.isPending} onClick={() => save.mutate(suggestion)}>Use {AVATAR_LABEL[suggestion]}</Button>
        </div>
      )}
      {save.error && <ErrorNote>{errorMessage(save.error)}</ErrorNote>}
    </div>
  );
}

/** Compact chooser on the map itself: same setting, saved to the profile. */
export function AvatarPreferenceSelect() {
  const profile = useProfile();
  const save = useSaveAvatar();
  if (!profile.data) return null;
  const current = profile.data.avatar_preference ?? null;
  return (
    <label className="inline-flex items-center gap-1.5 rounded-full bg-surface/95 py-1 pr-2 pl-3 text-xs text-ink shadow ring-1 ring-line" title="Who comes out of your house to take the order. Saved to your profile.">
      <House className="size-3.5" aria-hidden="true" />
      <span className="hidden sm:inline">At the door</span>
      <select
        value={current ?? 'neutral'}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value as AvatarPreference)}
        aria-label="Who comes out of the house to take the order"
        className="cursor-pointer rounded bg-transparent py-0.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        {CHOICES.map((c) => <option key={c} value={c}>{AVATAR_LABEL[c]}</option>)}
      </select>
    </label>
  );
}
