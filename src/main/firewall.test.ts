import test from 'node:test'
import assert from 'node:assert/strict'
import { homeIfaces, homeNets, knownFirewalls, linuxFirewallOf, RULE, ruleCommand } from './firewall.ts'

test('known security suites are found among process names, each once', () => {
  assert.deepEqual(knownFirewalls(['System', 'portmaster-core.exe', 'explorer.exe', 'AVP.EXE', 'bdagent.exe', 'vsserv.exe']), ['Portmaster', 'Kaspersky', 'Bitdefender'])
  assert.deepEqual(knownFirewalls(['portmaster-core', 'bash']), ['Portmaster'])
  assert.deepEqual(knownFirewalls(['', 'chrome.exe']), [])
})

test('the rule allows only this program, TCP 47321 and the local network, in every profile', () => {
  const cmd = ruleCommand('C:\\Users\\Jörg Müller\\AppData\\Local\\Programs\\KandleOS (neu)\\KandleOS.exe')!
  assert.ok(cmd.startsWith(`netsh advfirewall firewall delete rule name=${RULE} >nul & `))
  const add = cmd.split(' & ')[1]
  for (const part of ['dir=in', 'action=allow', 'program="C:\\Users\\Jörg Müller\\AppData\\Local\\Programs\\KandleOS (neu)\\KandleOS.exe"', 'protocol=TCP', 'localport=47321', 'remoteip=localsubnet', 'profile=any'])
    assert.ok(add.includes(part), part)
})

test('paths that could break out of the quoting are refused', () => {
  for (const exe of ['C:\\a"b\\x.exe', "C:\\it's\\x.exe", 'C:\\a&b\\x.exe', 'C:\\%TEMP%\\x.exe', 'C:\\a|b\\x.exe', 'C:\\a^b\\x.exe', ''])
    assert.equal(ruleCommand(exe), null, exe)
})

const net = (cidr: string, internal = false) => [{ family: 'IPv4', cidr, address: cidr.split('/')[0], internal }]

test('home networks: private ones of real network cards, each once', () => {
  assert.deepEqual(homeNets({ wlp1s0: net('192.168.178.169/24') }), ['192.168.178.0/24'])
  assert.deepEqual(homeNets({ eth0: net('172.20.77.5/20'), wlan0: net('172.20.70.9/20') }), ['172.20.64.0/20'])
  assert.deepEqual(
    homeNets({
      lo: net('127.0.0.1/8', true),
      docker0: net('172.17.0.1/16'),
      'br-1a2b3c4d5e6f': net('172.18.0.1/16'),
      podman0: net('10.88.0.1/16'),
      lxdbr0: net('10.5.5.1/24'),
      waydroid0: net('192.168.240.1/24'),
      veth12: net('10.1.0.1/24'),
      virbr0: net('192.168.122.1/24'),
      vmnet8: net('192.168.50.1/24'),
      vboxnet0: net('192.168.56.1/24'),
      tailscale0: net('100.100.1.2/32'),
      eth1: net('84.10.20.30/24'),
      eth2: [{ family: 'IPv6', cidr: 'fd00::1/64', address: 'fd00::1', internal: false }],
      // A bridge the user built for the real network card.
      br0: net('10.0.0.7/8'),
      'br-lan': net('192.168.3.4/24')
    }),
    ['10.0.0.0/8', '192.168.3.0/24']
  )
})

test('addresses for the pairing code: no container or VM network, but a VPN address', () => {
  const ifaces = { wlan0: net('192.168.1.20/24'), docker0: net('172.17.0.1/16'), tailscale0: net('100.100.1.2/32'), lo: net('127.0.0.1/8', true) }
  assert.deepEqual(homeIfaces(ifaces).map((a) => a.address), ['192.168.1.20', '100.100.1.2'])
  assert.deepEqual(homeIfaces({ docker0: net('172.17.0.1/16') }), [])
})

test('Linux firewall: the command opens only the pairing port, for ufw only to the home networks', () => {
  const nets = ['192.168.178.0/24', '10.0.0.0/8']
  assert.deepEqual(linuxFirewallOf('# x\nENABLED=yes\nLOGLEVEL=low\n', [], nets), {
    name: 'ufw',
    command: 'sudo ufw allow from 192.168.178.0/24 to any port 47321 proto tcp && sudo ufw allow from 10.0.0.0/8 to any port 47321 proto tcp'
  })
  assert.deepEqual(linuxFirewallOf('ENABLED=yes', [], []), { name: 'ufw', command: null })
  assert.deepEqual(linuxFirewallOf('ENABLED=no', ['bash'], nets), { name: null, command: null })
  assert.deepEqual(linuxFirewallOf(null, [' firewalld '], nets), {
    name: 'firewalld',
    command: 'sudo firewall-cmd --permanent --add-port=47321/tcp && sudo firewall-cmd --reload'
  })
})
