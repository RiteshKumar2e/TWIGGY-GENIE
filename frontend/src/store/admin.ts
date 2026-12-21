import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface AdminState {
  token: string | null;
  setToken: (token: string | null) => void;
}

export const useAdminAuth = create<AdminState>()(
  persist((set) => ({ token: null, setToken: (token) => set({ token }) }), { name: 'twiggy-admin-auth' }),
);
