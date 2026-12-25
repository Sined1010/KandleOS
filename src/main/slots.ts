/** All connections of the link server: room for a phone while one host holds a full share over IPv4 and one over IPv6. */
export const MAX_CONNECTIONS = 12

// One network card may have any number of IPv6 addresses: they all share one count. IPv4 comes as ::ffff:1.2.3.4.
// shortcut: a host that takes several IPv4 addresses still gets a share for each, count by network card (ARP) if that happens.
const groupOf = (addr: string): string => (addr.includes(':') && !addr.startsWith('::ffff:') ? 'ipv6' : addr)

/** Open connections per sender, so one host on the home network or VPN cannot take every slot of the link server. */
export function createSlots(perGroup: number) {
  const open = new Map<string, number>()
  return {
    /** False when this sender already holds `perGroup` connections; nothing is counted then. */
    take(addr: string): boolean {
      const group = groupOf(addr)
      const n = open.get(group) ?? 0
      if (n >= perGroup) return false
      open.set(group, n + 1)
      return true
    },
    give(addr: string): void {
      const group = groupOf(addr)
      const n = (open.get(group) ?? 1) - 1
      if (n > 0) open.set(group, n)
      else open.delete(group)
    }
  }
}
