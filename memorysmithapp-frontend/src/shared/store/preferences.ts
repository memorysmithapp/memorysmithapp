import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ShelfChoice, ShelfPage } from '../lib/shelf-order';

export type ThemeChoice = 'light' | 'dark' | 'system';

interface PreferencesState {
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
  /**
   * Whether the page open is drawn for paper (#258). Paper is white whatever
   * the reader chose, so while it is on the light theme is in force — and it
   * is never remembered: it belongs to the page, not to the person.
   */
  paper: boolean;
  setPaper: (paper: boolean) => void;
  /**
   * Whether the sidebar of the shell is folded to its icons (#414): the
   * reading takes the width, and the choice is the person's, so the browser
   * remembers it as it remembers the theme.
   */
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  /**
   * Whether the parts of the Context are folded in the sidebar of a notebook
   * (#748): one choice for every notebook, kept as the one above.
   */
  contextFolded: boolean;
  setContextFolded: (folded: boolean) => void;
  /**
   * How each shelf is shown and ordered (#600): cards or a list, and the
   * order. Kept per page in the browser, so it outlives signing out.
   */
  shelves: Partial<Record<ShelfPage, ShelfChoice>>;
  setShelf: (page: ShelfPage, choice: ShelfChoice) => void;
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      theme: 'system',
      setTheme: (theme) => set({ theme }),
      paper: false,
      setPaper: (paper) => set({ paper }),
      sidebarCollapsed: false,
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      contextFolded: false,
      setContextFolded: (contextFolded) => set({ contextFolded }),
      shelves: {},
      setShelf: (page, choice) =>
        set((state) => ({ shelves: { ...state.shelves, [page]: choice } })),
    }),
    {
      name: 'memorysmith.preferences',
      partialize: ({ theme, sidebarCollapsed, contextFolded, shelves }) => ({
        theme,
        sidebarCollapsed,
        contextFolded,
        shelves,
      }),
    },
  ),
);

export function resolveTheme(choice: ThemeChoice): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  // Read through the global, so a page drawn without a window — a note
  // rendered to markup — is light rather than an error.
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** The theme the page is drawn in: the choice of the person, unless it is paper. */
export function effectiveTheme(choice: ThemeChoice, paper: boolean): 'light' | 'dark' {
  return paper ? 'light' : resolveTheme(choice);
}
