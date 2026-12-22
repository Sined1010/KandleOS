// Windows: a firewall rule just for phone pairing – this program, TCP port 47321, devices of the local
// network – so pairing works while Windows treats the home network as "public". Switching the whole network to
// "private" instead would open more than KandleOS needs (discovery, file sharing).
// Linux: KandleOS changes nothing there, it only names the firewall it finds and the command that opens the port.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { isPrivateAddress, LINK_PORT } from '../shared/link.ts'
import { t } from '../shared/i18n.ts'

export const RULE = 'KandleOS-Handy-Kopplung'
// The cmd and PowerShell quoting below holds for plain paths only; anything else is refused, not escaped.
const SAFE_PATH = /^[\p{L}\p{N} _\-.\\:()]+$/u

/** cmd.exe line that replaces our rule with a fresh one for `exe`; null for a path with unusual characters. */
export function ruleCommand(exe: string): string | null {
  if (!SAFE_PATH.test(exe)) return null
  const fw = 'netsh advfirewall firewall'
  return (
    `${fw} delete rule name=${RULE} >nul & ` +
    `${fw} add rule name=${RULE} dir=in action=allow program="${exe}" protocol=TCP localport=${LINK_PORT} remoteip=localsubnet profile=any`
  )
}

const run = (file: string, args: string[]): Promise<boolean> =>
  new Promise((resolve) => execFile(file, args, { windowsHide: true }, (err) => resolve(!err)))

/** Whether our rule exists (reading rules needs no admin rights); null off Windows. */
export async function hasFirewallRule(): Promise<boolean | null> {
  if (process.platform !== 'win32') return null
  return run('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE}`])
}

// Security suites that often block incoming connections without asking, by process name (lower case, no .exe).
const OTHER: Record<string, string> = {
  'portmaster-core': 'Portmaster',
  avp: 'Kaspersky',
  ekrn: 'ESET',
  vsserv: 'Bitdefender',
  bdagent: 'Bitdefender',
  nortonsecurity: 'Norton'
}

/** Names of known security suites among running process names, each once. */
export function knownFirewalls(processes: string[]): string[] {
  const names = processes.map((p) => OTHER[p.trim().toLowerCase().replace(/\.exe$/, '')]).filter(Boolean)
  return [...new Set(names)]
}

function processes(): Promise<string[]> {
  const [file, args] = process.platform === 'win32' ? ['tasklist', ['/FO', 'CSV', '/NH']] : ['ps', ['-eo', 'comm=']]
  return new Promise((resolve) =>
    execFile(file, args, { windowsHide: true }, (err, out) =>
      resolve(err ? [] : String(out).split(/\r?\n/).map((l) => l.split('","')[0].replace(/^"/, '')))
    )
  )
}

/** Security suites running on this PC that may block the phone (for the pairing help). */
export const otherFirewalls = async (): Promise<string[]> => knownFirewalls(await processes())

// Networks of containers and virtual machines: no phone is in there. Docker's own bridges are br-<12 hex digits>.
const VIRTUAL = /^(docker|br-[0-9a-f]{12}$|veth|virbr|vmnet|vboxnet|podman|cni|lxc|lxd|incus|waydroid)/

type Iface = { family: string; cidr: string | null; address: string; internal: boolean }

/** This PC's private IPv4 addresses a phone could reach (home network, VPN). */
export const homeIfaces = (ifaces: Record<string, Iface[] | undefined>): Iface[] =>
  Object.entries(ifaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address))

/** The networks of those addresses ("192.168.178.0/24"), each once. */
export function homeNets(ifaces: Record<string, Iface[] | undefined>): string[] {
  const nets = homeIfaces(ifaces).flatMap((a) => {
    const bits = Number(a.cidr?.split('/')[1])
    // /32: a VPN's own address, no network around it.
    if (!(bits >= 1 && bits < 32)) return []
    const ip = a.address.split('.').reduce((n, p) => n * 256 + Number(p), 0)
    const size = 2 ** (32 - bits)
    const start = Math.floor(ip / size) * size
    return [`${[24, 16, 8, 0].map((s) => (start >>> s) & 255).join('.')}/${bits}`]
  })
  return [...new Set(nets)]
}

export interface LinuxFirewall {
  name: 'ufw' | 'firewalld' | null
  /** For the user to paste into a terminal; built only from this PC's own networks and the fixed port. */
  command: string | null
}

export function linuxFirewallOf(ufwConf: string | null, running: string[], nets: string[]): LinuxFirewall {
  if (/^\s*ENABLED=yes\s*$/im.test(ufwConf ?? ''))
    return { name: 'ufw', command: nets.map((n) => `sudo ufw allow from ${n} to any port ${LINK_PORT} proto tcp`).join(' && ') || null }
  if (running.some((p) => p.trim() === 'firewalld'))
    return { name: 'firewalld', command: `sudo firewall-cmd --permanent --add-port=${LINK_PORT}/tcp && sudo firewall-cmd --reload` }
  return { name: null, command: null }
}

/** The active Linux firewall and the command that lets the phone in; null off Linux. */
export async function linuxFirewall(): Promise<LinuxFirewall | null> {
  if (process.platform !== 'linux') return null
  return linuxFirewallOf(await readFile('/etc/ufw/ufw.conf', 'utf8').catch(() => null), await processes(), homeNets(networkInterfaces()))
}

/** Asks Windows once for admin rights (UAC) and sets up the rule; true if it exists afterwards. */
export async function addFirewallRule(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const cmd = ruleCommand(process.execPath)
  if (!cmd) throw new Error(t('Der Programmpfad enthält ungewöhnliche Zeichen; bitte die Regel von Hand anlegen.'))
  // Encoded, so no quoting layer between Node, PowerShell and cmd can break it; cancelling the UAC prompt
  // makes Start-Process fail, and the check below tells.
  const ps = `Start-Process -FilePath cmd.exe -ArgumentList '/c ${cmd}' -Verb RunAs -Wait -WindowStyle Hidden`
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')])
  return (await hasFirewallRule()) === true
}
