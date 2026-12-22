import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AuthState {
  token: string | null;
  /** True right after the user chose to sign out, so guards send them home rather than to login. */
  signedOut: boolean;
  setToken: (token: string | null) => void;
  signOut: () => void;
}

/** Only the access token is persisted; the profile always comes from the server. */
export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      signedOut: false,
      setToken: (token) => set({ token, signedOut: false }),
      signOut: () => set({ token: null, signedOut: true }),
    }),
    { name: 'twiggy-auth', partialize: (s) => ({ token: s.token }) },
  ),
);
