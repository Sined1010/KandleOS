import test from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from './i18n.ts'
import { unitsOf, unitsOk, type SyncSlice } from './sync.ts'
import { applyList, fromTv, isBackupText, listName, listText, parseList, planList, toTv } from './tvList.ts'

setLang('de')
let n = 0
const folder = (name: string, symbols: string[]) => ({ id: `f${n++}`, name, symbols })

test('TradingView symbols become KandleOS symbols', () => {
  const cases: [string, string][] = [
    // Whole entries first: under a stock exchange's prefix these would turn into stocks that do not exist.
    ['SP:SPX', '^GSPC'], ['NASDAQ:NDX', '^NDX'], ['NASDAQ:IXIC', '^IXIC'], ['DJ:DJI', '^DJI'], ['XETR:DAX', '^GDAXI'], ['XETR:MDAX', '^MDAXI'],
    ['CBOE:VIX', '^VIX'], ['TVC:VIX', '^VIX'], ['TVC:NI225', '^N225'], ['COMEX:GC1!', 'GC=F'], ['COMEX:SI1!', 'SI=F'], ['COMEX:HG1!', 'HG=F'],
    ['NYMEX:CL1!', 'CL=F'], ['CME_MINI:ES1!', 'ES=F'], ['CME_MINI:NQ1!', 'NQ=F'],
    ['NASDAQ:AAPL', 'AAPL'], ['NYSE:BRK.B', 'BRK-B'], ['NYSE:MKC.V', 'MKC-V'], ['AMEX:SPY', 'SPY'], ['BATS:ARKK', 'ARKK'], ['OTC:NSRGY', 'NSRGY'],
    ['XETR:SAP', 'SAP.DE'], ['FWB:BMW', 'BMW.F'], ['LSE:VOD', 'VOD.L'], ['MIL:ENI', 'ENI.MI'], ['BME:SAN', 'SAN.MC'], ['SIX:NESN', 'NESN.SW'],
    ['VIE:OMV', 'OMV.VI'], ['TSX:RY', 'RY.TO'], ['TSE:7203', '7203.T'], ['ASX:BHP', 'BHP.AX'], ['HKEX:700', '0700.HK'], ['HKEX:9988', '9988.HK'],
    ['OMXSTO:VOLV_B', 'VOLV-B.ST'], ['OMXCOP:NOVO_B', 'NOVO-B.CO'], ['OSL:EQNR', 'EQNR.OL'],
    ['FX:EURUSD', 'EURUSD=X'], ['OANDA:USDJPY', 'USDJPY=X'], ['BINANCE:BTCUSDT', 'BTCUSDT'], ['BINANCE:ETHBTC', 'ETHBTC'],
    ['AAPL', 'AAPL'], ['brk.b', 'BRK-B'], ['SAP.DE', 'SAP.DE'], ['MC.PA', 'MC.PA'], ['BMW.F', 'BMW.F'], ['^GDAXI', '^GDAXI']
  ]
  for (const [tv, symbol] of cases) assert.deepEqual(fromTv(tv), { symbol }, tv)
})

test('a common coin from another exchange is shown from Binance, and says so', () => {
  for (const x of ['COINBASE:BTCUSD', 'BITSTAMP:BTCUSD', 'BYBIT:BTCUSDT', 'CRYPTO:BTCUSD']) assert.deepEqual(fromTv(x), { symbol: 'BTCUSDT', viaBinance: true }, x)
  assert.deepEqual(fromTv('BINANCE:BTCUSD'), { symbol: 'BTCUSDT' })
  assert.deepEqual(fromTv('COINBASE:NOSUCHUSD'), { why: 'form' })
})

test('what is unclear is refused with its reason, never guessed', () => {
  const cases: [string, string][] = [
    ['EURONEXT:MC', 'euronext'], ['BYBIT:BTCUSDT.P', 'perpetual'], ['BINANCE:BTCUSDT.P', 'perpetual'], ['NSE:TCS', 'exchange'], ['TVC:GOLD', 'exchange'],
    ['CONSTRUCTOR:X', 'exchange'], ['LSE:BT.A', 'form'], ['TSX:BIP.UN', 'form'], ['XETR:VOLV_B', 'form'], ['XETR:ABC-B', 'form'], ['HKEX:ABC', 'form'], ['NASDAQ:AAPL/NASDAQ:MSFT', 'form'],
    ['NYSE:BAC/PL', 'form'], ['NASDAQ:', 'form'], ['NYSE:WWBTC', 'form'], ['OANDA:XAUUSD', 'form'], ['HELLO WORLD', 'form'], ['123', 'form'], ['../X', 'form']
  ]
  for (const [tv, why] of cases) assert.deepEqual(fromTv(tv), { why }, tv)
})

test('sections become folders; commas, line ends, BOM and case do not matter', () => {
  const list = parseList('\uFEFF###Tech,NASDAQ:AAPL,\r\nnyse:brk.b\r\n###Krypto\r\nBINANCE:BTCUSDT, COINBASE:ETHUSD,EURONEXT:MC', 'Meine Liste.txt')
  assert.deepEqual(list, {
    sections: [{ name: 'Tech', symbols: ['AAPL', 'BRK-B'] }, { name: 'Krypto', symbols: ['BTCUSDT', 'ETHUSDT'] }],
    rejected: [{ entry: 'EURONEXT:MC', why: 'euronext' }],
    viaBinance: 1
  })
})

test('values without a section go to a folder named after the file; same names meet, empty ones go', () => {
  const list = parseList('AAPL\nAAPL\n###\nMSFT\n###Leer\n###Krypto\nBINANCE:BTCUSDT\n###crypto \nBINANCE:BTCUSDT,BINANCE:ETHUSDT', 'Meine Liste.TXT')
  assert.deepEqual(list.sections, [{ name: 'Meine Liste', symbols: ['AAPL', 'MSFT'] }, { name: 'Krypto', symbols: ['BTCUSDT', 'ETHUSDT'] }])
  assert.equal(parseList(`###${'x'.repeat(60)}\nAAPL`, 'a.txt').sections[0].name.length, 40)
  assert.equal(parseList('AAPL', '.txt').sections[0].name, 'Watchlist')
})

test('too long, empty or no text: refused as a whole', () => {
  const many = (k: number) => Array.from({ length: k }, (_, i) => `TSE:${1000 + i}`).join(',')
  assert.equal(parseList(many(2000), 'a.txt').sections[0].symbols.length, 2000)
  assert.throws(() => parseList(many(2001), 'a.txt'), /2000/)
  for (const bad of ['', '\uFEFF \r\n,', '###Nur ein Name', '\xFF\xD8\0\0JFIF']) assert.throws(() => parseList(bad, 'a.txt'), /weder eine KandleOS-Sicherung noch/)
})

test('a backup is told from a list by its first sign', () => {
  assert.equal(isBackupText('\uFEFF {"app"'), true)
  assert.equal(isBackupText('NASDAQ:AAPL'), false)
})

test('importing only adds: known folders grow at the end, others stay as they are, twice changes nothing', () => {
  const before = [folder('Crypto', ['BTCUSDT']), folder('Depot', ['AAPL'])]
  const sections = [{ name: 'Krypto', symbols: ['BTCUSDT', 'ETHUSDT'] }, { name: 'Tech', symbols: ['AAPL', 'MSFT'] }]
  assert.deepEqual(planList(before, sections), [{ name: 'Crypto', isNew: false, add: ['ETHUSDT'], have: 1 }, { name: 'Tech', isNew: true, add: ['AAPL', 'MSFT'], have: 0 }])
  const after = applyList(before, sections, folder)
  assert.deepEqual(after.map((f) => [f.name, f.symbols]), [['Crypto', ['BTCUSDT', 'ETHUSDT']], ['Depot', ['AAPL']], ['Tech', ['AAPL', 'MSFT']]])
  assert.equal(after[1], before[1])
  assert.deepEqual(before[0].symbols, ['BTCUSDT'])
  assert.deepEqual(applyList(after, sections, () => assert.fail('no new folder')), after)
  assert.deepEqual(planList(after, sections).map((p) => p.add), [[], []])
})

test('a folder with exactly the name wins over one that only means the same', () => {
  const after = applyList([folder('Crypto', []), folder('Krypto', [])], [{ name: 'krypto', symbols: ['BTCUSDT'] }], folder)
  assert.deepEqual(after.map((f) => f.symbols), [[], ['BTCUSDT']])
})

test('what KandleOS writes it reads back, with the exchange where that is clear', () => {
  const symbols = ['AAPL', 'BRK-B', 'MKC-V', 'SAP.DE', '0700.HK', 'VOLV-B.ST', 'MC.PA', 'BMW.F', '^GDAXI', '^MDAXI', 'GC=F', 'EURUSD=X', 'BTCUSDT', 'ETHBTC', 'BT-A.L', '^VIX']
  const text = listText([folder('A, B', symbols), folder('Leer', []), folder('Ordner 2', ['AAPL'])])
  const back = parseList(text, 'x.txt')
  assert.deepEqual(back, { sections: [{ name: 'A  B', symbols }, { name: 'Ordner 2', symbols: ['AAPL'] }], rejected: [], viaBinance: 0 })
  assert.deepEqual(['SAP.DE', 'BTCUSDT', 'BRK-B', 'MKC-V', 'MC.PA', '0700.HK', 'AAPL', '^MDAXI'].map(toTv), ['XETR:SAP', 'BINANCE:BTCUSDT', 'BRK.B', 'MKC-V', 'MC.PA', 'HKEX:700', 'AAPL', 'XETR:MDAX'])
  assert.equal(listName('2026-12-22'), 'kandleos-watchlist-2026-12-22.txt')
})

test('a full import still syncs to the phone', () => {
  const symbols = parseList(Array.from({ length: 2000 }, (_, i) => `TSE:${1000 + i}`).join('\n'), 'a.txt').sections
  const folders = applyList([], symbols, (name, list) => ({ ...folder(name, list), collapsed: false }))
  assert.equal(unitsOk(unitsOf({ folders, pinned: [], names: {}, tabs: [], drawings: {}, charts: [], indicators: {}, alarms: [] } as unknown as SyncSlice)), true)
})

test('a share class typed with a dot is the same value: reading the own export adds nothing', () => {
  const own = [folder('Depot', ['BRK.B', 'MKC.V'])]
  const { sections } = parseList(listText(own), 'x.txt')
  assert.deepEqual(planList(own, sections), [{ name: 'Depot', isNew: false, add: [], have: 2 }])
  assert.equal(applyList(own, sections, folder), own)
})

test('the own export goes back into the same folder, also one whose name has a comma (the list cannot carry it)', () => {
  const own = [folder('Tech, KI', ['AAPL']), folder('Krypto', ['BTCUSDT'])]
  const { sections } = parseList(listText(own), 'x.txt')
  assert.deepEqual(planList(own, sections).map((p) => [p.name, p.isNew, p.have]), [['Tech, KI', false, 1], ['Krypto', false, 1]])
  assert.equal(applyList(own, sections, folder).length, 2)
})
