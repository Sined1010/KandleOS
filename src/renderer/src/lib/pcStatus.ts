import { create } from 'zustand'

/**
 * The phone's view of its paired PC (src/mobile/link.ts keeps it current); shared components read it to grey out
 * what needs the PC. syncFailed: the PC answered, but the last sync did not go through (it is not off); 'pc'/'phone':
 * the two apps store different things (shared/sync.ts SYNC_FORMAT), and that side is the older one. pcId: whose copies
 * count; null without a pairing.
 */
export const usePcStatus = create<{ state: 'none' | 'online' | 'offline'; pcId: string | null; pcName: string; lastSeen: number | null; syncFailed: boolean | 'pc' | 'phone' }>(() => ({
  state: 'none',
  pcId: null,
  pcName: '',
  lastSeen: null,
  syncFailed: false
}))

/** Another PC, or none: its id first, in one step, so a late answer of the old one is dropped (analysisView.ts); then the copies of its runs and books go. */
export async function switchPc(pcId: string | null, store: () => Promise<{ clearPc(): Promise<void> }>): Promise<void> {
  usePcStatus.setState({ pcId })
  // Copies that cannot be removed show for no other PC, and must not keep the phone from being unpaired.
  await store().then((s) => s.clearPc()).catch(() => {})
}
