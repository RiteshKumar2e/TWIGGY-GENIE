import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AuthState {
  token: string | null;
  setToken: (token: string | null) => void;
}

/** Only the access token is persisted; the profile always comes from the server. */
export const useAuth = create<AuthState>()(
  persist((set) => ({ token: null, setToken: (token) => set({ token }) }), { name: 'twiggy-auth' }),
);
