import type { Api } from '../preload'
import type { AgentsEvent, AgentsStatus, SavedAnalysis } from '../main/agents'
import type { AnalysisEnd, AnalysisJob } from '../main/analysisJob'
import type { NewAnalysis, RunRequest, Step } from '../main/analysisRun'
import type { CoverageRow } from '../shared/analysis/coverage'
import { checkPreview } from '../shared/analysis/peerList'
import type { SummaryRow } from '../shared/archive'
import { setHttp } from '../data/http'
import { goesOn, onPairedPc, seenEnd, trimSeries, waitForModel, waitForRun, type AgentsEnd, type AgentsJob, type Call, type PcRun } from './remote'
import { alpacaHasKeys, setAlpacaKeys, useAlpacaKeyStore, type AlpacaKeys } from '../data/alpaca'
import {
  companyInfo,
  finnhubCheck,
  searchSymbols,
  setStockSource,
  stockCandles,
  stockQuotes,
  stockSourceNow,
  symbolName,
  warmSearch
} from '../data/stocks'
import { bafinDeals } from '../data/events/bafin'
import { setBafinSource, symbolEvents } from '../data/events/symbolEvents'
import { checkDeals } from '../shared/events'
import { checkAgentsConfig, runsLocally } from '../shared/agents'
import { t } from '../shared/i18n'
import { checkAnalyses } from '../shared/savedAnalysis'
import { FINNHUB_KEY_RE, SYMBOL_RE } from '../shared/types'
import { createPhoneBackup } from './backup'
import { pickText, saveAs } from './backupFiles'
import { capHttp } from './capHttp'
import { usePcStatus } from '../renderer/src/lib/pcStatus'
import { askEither, tell } from './MessageBox'
import { appFiles } from './files'
import { secCache } from './secCache'
import { KandleNative } from './native'
import { createStoreSaver, readStore } from './storeFile'
import { noAnswer } from './linkClient'
import { chooseRoute, keptRoute, runPath, useAiRoute } from './aiRoute'
import type { OwnStore } from './ownStore'

// window.api on the phone: the same contract the desktop preload offers (src/preload/index.ts), so the
// store, services and components run unchanged. Stock data runs right here (src/data/*) over native HTTP;
// the forecast model and the analysis run on the paired PC (Abschnitt 3, remote.ts).

const notHere = () => Promise.reject(new Error(t('Am Handy nicht verfügbar')))
const noop = () => () => {}

async function secret(name: string): Promise<string | null> {
  return (await KandleNative.secureGet({ name })).value
}

// Loaded on first use: link.ts pulls in the store, which must not load before window.api exists (main.tsx).
const pc = async (op: string, args?: unknown, timeoutMs?: number, only?: string | null, before?: () => void): Promise<unknown> => (await import('./link')).call(op, args, timeoutMs, only, before)

// BaFin on the phone: first directly (native HTTP); BaFin's server sends malformed headers, which Android's HTTP
// stack may refuse, so then through the paired PC. Without a reachable PC the list says that German insider data
// comes through the PC; data that came through it says so under the list (the WebView's console is not logged).
setBafinSource(async (isin) => {
  try {
    return await bafinDeals(isin)
  } catch {
    // asked through the PC below
  }
  // A PC known to be off (away from home) is not tried: each of its addresses would wait 20 s, and the other link
  // calls (sync, analyses) wait behind it.
  if (usePcStatus.getState().state === 'offline') throw Object.assign(new Error('offline'), { name: 'PcNeeded' })
  try {
    const r = (await pc('events.bafin', isin, 20_000)) as { deals?: unknown; hidden?: unknown } | null
    const hidden = typeof r?.hidden === 'number' && Number.isFinite(r.hidden) && r.hidden >= 0 ? Math.floor(r.hidden) : 0
    return { deals: checkDeals(r?.deals), hidden, via: 'pc' as const }
  } catch (e) {
    const msg = (e as Error).message
    // No PC, or one too old to know the request: say where the data would come from.
    if (noAnswer(e)) throw Object.assign(new Error(msg), { name: 'PcNeeded' })
    throw e
  }
})
const me = async () => (await import('./link')).deviceId()
const progress = new Set<(pct: number) => void>()
const agentEvents = new Set<(e: AgentsEvent) => void>()
// "Abbrechen" keeps a start still waiting in line from being sent; a run under way ends by PcRun.cancel.
let cancelRun = false
const steps = new Set<(s: Step | null) => void>()
// The same for the own analysis, apart; a run on this phone ends by it.
let cancelOwn = false
// The way of the analysis run in flight: cancel and the shown route follow it, not a later check.
let inFlight: 'pc' | 'own' | null = null
// The run in flight on the PC: a cancel goes there, never to another one paired meanwhile, and nowhere once the run is over.
let analysisPc: PcRun | null = null
// The newest search for peers: an older one stops waiting for its turn.
let peerAsks = 0
let agentsPc: PcRun | null = null
// A TradingAgents run not started here (or before a restart) is shown from `job`: its cancel goes to the PC that named it.
let jobPc: string | null = null
// A PC known to be off is not asked: each address would hold the link 15 s.
const pcOff = () => usePcStatus.getState().state === 'offline'

// The phone's own analysis (no PC that offers it): loaded on first use, it pulls in the whole run.
const ownRun = () => import('./ownRun')
let ownStore: Promise<OwnStore> | undefined
/** The one store of the own runs: its queue is per instance, so everything shares it. */
export const appOwnStore = (): Promise<OwnStore> =>
  (ownStore ??= import('./ownStore').then(
    (m) => m.createOwnStore(appFiles),
    // A failed load is tried again next time, not kept.
    (e) => {
      ownStore = undefined
      throw e
    }
  ))
let settleFirst!: (fn: () => Promise<number>) => void
const settling = new Promise<() => Promise<number>>((ok) => (settleFirst = ok))
/** Before the pairing starts, changes or ends: analysisView.ts beforePairing. Waits for createMobileApi: a 0 would say that no entry is open. */
export const beforePairing = async (): Promise<number> => (await settling)()
const ownWay = () => useAiRoute.getState().route === 'own'
// Runs are never deleted: once there is one, the folders are not read again.
let savedRuns = false
const runsHere = async () => {
  const own = await appOwnStore().catch(() => null)
  savedRuns ||= !!(await own?.ownIds().catch(() => []))?.length
  return { savedRuns, asked: (await own?.asked().catch(() => [])) ?? [] }
}
// Shares the id of AnalysisWorker.java: a newer "done" replaces the older one.
const DONE_NOTIFICATION = 0x10000001
/** Before a run: asks for the permission and takes the last run's notification off, or Android would only change its text, without a sound. */
const readyToNotify = () => Promise.allSettled([KandleNative.requestNotify(), KandleNative.cancelNotification({ id: DONE_NOTIFICATION })])

/** Saved analyses from the PC; each fetch is kept, so they can be read without the PC too. */
async function results(symbol: string, call: Call = pc): Promise<SavedAnalysis[]> {
  if (!SYMBOL_RE.test(symbol)) return []
  const file = `analyses/${symbol}.json`
  try {
    // A PC known to be off is not asked: each of its addresses would wait 15 s, and the link's other calls wait behind.
    if (usePcStatus.getState().state === 'offline') throw new Error('offline')
    // Checked before it is kept: a broken entry from the PC must not break the app on every later start either.
    const list = checkAnalyses(await call('agents.results', symbol, 15_000), 500)
    await appFiles.write(file, JSON.stringify(list)).catch(() => {})
    return list
  } catch {
    try {
      return checkAnalyses(JSON.parse((await appFiles.read(file)) ?? '[]'), 500)
    } catch {
      return []
    }
  }
}

export async function createMobileApi(): Promise<Api> {
  setHttp(capHttp)
  // storeGet and keyGet are synchronous on the desktop (sendSync); here their values are read up front.
  // An unreadable store that could not be set aside: start empty, and save nothing over it this session.
  let locked = false
  const first = await readStore(appFiles, Date.now(), () =>
    tell(t('Die alte Datei liegt als Kopie im Datenordner; KandleOS startet leer.'), { title: t('Gespeicherte Daten waren beschädigt') })
  ).catch(() => ((locked = true), null))
  const saver = createStoreSaver(appFiles, first)
  let storeWarned = false
  let finnhub = (await secret('finnhub')) ?? ''
  let alpaca: AlpacaKeys | null = null
  try {
    alpaca = JSON.parse((await secret('alpaca')) ?? 'null')
  } catch {
    alpaca = null
  }
  useAlpacaKeyStore(
    () => alpaca,
    async (k) => {
      alpaca = k
      if (k) await KandleNative.secureSet({ name: 'alpaca', value: JSON.stringify(k) })
      else await KandleNative.secureRemove({ name: 'alpaca' })
    }
  )

  const ownOpts = async (cancelled: () => boolean) => ({
    store: await appOwnStore(),
    key: (p: string) => secret(`ai-${p}`),
    finnhub: () => finnhub,
    cancelled,
    onStep: (s: Step) => steps.forEach((cb) => cb(s)),
    used: { in: 0, out: 0 },
    secCache: secCache(appFiles),
    // async: a synchronous throw of the plugin must not replace the run's result.
    screen: async (on: boolean) => KandleNative.keepScreenOn({ on }),
    side: async () => (await appOwnStore()).side(usePcStatus.getState().pcId)
  })
  // The lists and the book, on every way: the phone's own and the paired PC's as one.
  const view = async () =>
    (await import('./analysisView')).createAnalysisView({
      store: await appOwnStore(),
      opts: () => ownOpts(() => false),
      pc,
      pcId: () => usePcStatus.getState().pcId,
      pcReady: () => usePcStatus.getState().state === 'online'
    })
  settleFirst(async () => (await view()).beforePairing())

  // One analysis run on the way it was started on (analysis.run below sets inFlight around it).
  const runOn = async (path: 'pc' | 'own', req: RunRequest): Promise<NewAnalysis> => {
    cancelOwn = false
    if (path === 'own') {
      await readyToNotify()
      const { runOwn } = await ownRun()
      const o = await ownOpts(() => cancelOwn)
      // No verdict in the notification.
      const say = async (title: string) => {
        if (document.visibilityState === 'hidden') await KandleNative.showNotification({ id: DONE_NOTIFICATION, title, body: '' }).catch(() => {})
      }
      try {
        const a = await runOwn(req, o)
        await say(t('Analyse {symbol} fertig', { symbol: req.symbols[0] }))
        return a
      } catch (e) {
        if (!cancelOwn) await say(t('Analyse {symbol} abgebrochen', { symbol: req.symbols[0] }))
        throw e
      } finally {
        steps.forEach((cb) => cb(null))
      }
    }
    // Field by field: replay dates and the live book never go from the phone (the PC drops them too). Provider and model are
    // the ones shown here; the PC refuses the run if it has others by now.
    const sent = { method: req.method, symbols: req.symbols, provider: req.provider, model: req.model, sourceId: req.sourceId, folderId: req.folderId, ...(req.method === 'peers' && req.peers !== undefined && { peers: req.peers }), ...(req.book === 'test' && { book: 'test' }) }
    return onPairedPc(pc, usePcStatus, () => cancelOwn, me, async (run) => {
      analysisPc = run
      const { call, left } = run
      await readyToNotify()
      const started = await run.start('analysis.start', sent)
      await KandleNative.watchAnalysis({ symbol: req.symbols[0], started, op: 'analysis.job' }).catch(() => {})
      try {
        const end = await waitForRun<AnalysisJob, AnalysisEnd>(call, started, (j) => steps.forEach((cb) => cb(j.step)), undefined, undefined, 'analysis.job', left, runsLocally(req.provider, req.model))
        run.ended()
        if (end.error) throw new Error(end.error)
        // No list: the run is done all the same, and "PC not reachable" would invite a second paid one.
        const list = (await Promise.race([(end.folderId ? call('analysis.listFolder', end.folderId, 15_000) : call('analysis.list', req.symbols[0], 15_000)).catch(() => []), left])) as NewAnalysis[]
        const done = list.find((a) => a.id === end.id)
        if (!done) throw new Error(t('Die Analyse ist fertig, ließ sich aber nicht laden'))
        return done
      } finally {
        steps.forEach((cb) => cb(null))
        if (!run.lost()) await seenEnd(() => KandleNative.unwatchAnalysis())
      }
    }).finally(() => (analysisPc = null))
  }

  return {
    storeGet: () => {
      // Thrown, the store's load fails: it then saves nothing this session and says so (useStore.ts, notify below).
      if (locked) throw new Error('store locked')
      return saver.text()
    },
    storeSet: async (data) => {
      if (locked) return false
      // Every write holds the whole store, so the next one that works repairs the file; tell the user once meanwhile.
      try {
        const saved = await saver.save(data)
        storeWarned = false
        return saved
      } catch (e) {
        if (!storeWarned) tell(t('Änderungen konnten nicht gespeichert werden ({error}). Ist der Speicher des Handys voll?', { error: (e as Error).message }))
        storeWarned = true
        return false
      }
    },
    setLanguage: () => {},
    setStockSource: (source, yahooExtra = false) => setStockSource(source, yahooExtra),
    alpacaHasKeys: async () => alpacaHasKeys(),
    alpacaSetKeys: (id, secretKey) => setAlpacaKeys(id, secretKey),
    keyGet: () => finnhub,
    keySet: async (key) => {
      if (key && !FINNHUB_KEY_RE.test(key)) return
      finnhub = key
      if (key) await KandleNative.secureSet({ name: 'finnhub', value: key })
      else {
        const done = await KandleNative.secureRemove({ name: 'finnhub' })
        if (done && !done.saved) throw new Error(t('Der Key ließ sich nicht dauerhaft löschen und ist nach einem Neustart wieder da. Ist der Speicher voll?'))
      }
    },
    stockCandles: (symbol, tf, key, extended = false, older, standIn = false) => stockCandles(symbol, tf, key, extended, older, standIn),
    stockQuotes: (symbols) => stockQuotes(symbols),
    searchSymbols: (query) => searchSymbols(query),
    warmSearch,
    finnhubCheck: (key) => finnhubCheck(key),
    symbolName: (symbol) => symbolName(symbol),
    companyInfo: (symbol, key) => companyInfo(symbol, key),
    events: (symbol, key) => symbolEvents(symbol, key),
    // An unreadable store cannot be exported, but a backup may replace it.
    backup: createPhoneBackup({
      store: saver.text,
      own: appOwnStore,
      holdRuns: async () => (await ownRun()).holdRuns(t('Gerade wird eine Sicherung eingespielt. Starte die Analyse danach.')),
      ownFile: () => askEither(t('Stammt diese Datei von deinem eigenen Handy? Bei „Nein“ bleiben ihre Analysen und Buch-Einträge nur auf diesem Handy und gehen nicht an den PC.'), t('Ja'), t('Nein')),
      notice: (text) => tell(text, { title: t('Nicht alles wurde übernommen') }),
      replace: saver.replace,
      pauseSync: async () => (await import('../renderer/src/services/sync')).pauseSync(),
      saveAs,
      pickText,
      reload: () => window.location.reload(),
      version: __APP_VERSION__,
      now: () => new Date()
    }),
    // The phone shows the license texts as a page of its own (MobileApp listens).
    openLicenses: async () => {
      window.dispatchEvent(new Event('kandleos:licenses'))
      return ''
    },
    latestVersion: async () => null,
    // The forecast model and TradingAgents run on the paired PC (Abschnitt 3); the window here computes the rest.
    forecast: async (series, groups) => {
      if (!(await pc('model.ready'))) await waitForModel(pc, (pct) => progress.forEach((cb) => cb(pct)))
      return (await pc('forecast', { series: trimSeries(series), groups }, 120_000)) as number[][][]
    },
    // The archive stays on the PC, which also settles it (it has every source the phone has).
    archive: {
      add: (entry) => pc('archive.add', entry) as Promise<boolean>,
      due: async () => [],
      split: async () => null,
      settle: async () => {},
      summary: (key) => (pc('archive.summary', key) as Promise<Record<string, SummaryRow>>).catch(() => ({})),
      clear: notHere
    },
    // Paper trading needs the replay, which only the PC has.
    practice: { list: async () => [], append: async () => {} },
    journal: { saveCsv: async () => null },
    // The phone shares through Android (share.ts) instead.
    chartCapture: async () => {},
    chartImage: async () => null,
    modelReady: () => (pc('model.ready') as Promise<boolean>).catch(() => false),
    // Offered in the PC window only.
    loadModel: notHere,
    onForecastProgress: (cb) => {
      progress.add(cb)
      return () => void progress.delete(cb)
    },
    // Alarms notify through KandleNative (alarmWatch.ts); this is the store's notice that nothing is saved.
    notify: (title, body) => tell(body, { title }),
    agents: {
      status: async () => {
        try {
          const status = (await pc('agents.status')) as AgentsStatus
          // The analysis runs with the PC's settings; the phone's own (unsynced) copy takes them over.
          const config = checkAgentsConfig(await pc('agents.config'))
          if (Object.keys(config).length) {
            const { useStore } = await import('../renderer/src/store/useStore')
            useStore.setState((s) => ({ agentsConfig: { ...s.agentsConfig, ...config } }))
          }
          return status
        } catch {
          return { supported: true, installed: false }
        }
      },
      install: notHere,
      remove: notHere,
      onSetup: noop,
      keys: () => (pc('agents.keys') as Promise<Record<string, boolean>>).catch(() => ({})),
      setKey: notHere,
      run: async (req) => {
        cancelRun = false
        return onPairedPc(pc, usePcStatus, () => cancelRun, me, async (run) => {
          agentsPc = run
          const { call, left } = run
          await readyToNotify()
          const started = await run.start('agents.start', req)
          // Should the app be closed meanwhile, the background check reports the end (AnalysisWorker.java).
          await KandleNative.watchAnalysis({ symbol: req.symbol, started }).catch(() => {})
          try {
            const end = await waitForRun(
              call,
              started,
              (j) => agentEvents.forEach((cb) => cb({ event: 'tool', node: j.node, name: j.tool, calls: j.calls, tokensIn: j.tokensIn, tokensOut: j.tokensOut })),
              undefined,
              undefined,
              'agents.job',
              left
            )
            run.ended()
            if (end.error) throw new Error(end.error)
            const done = (await Promise.race([results(req.symbol, call), left])).find((a) => a.id === end.id)
            if (!done) throw new Error(t('Die Analyse ist fertig, ließ sich aber nicht laden'))
            return done
          } finally {
            if (!run.lost()) await seenEnd(() => KandleNative.unwatchAnalysis())
          }
        })
          .catch((e) => {
            // Its panel may be closed by now, and the chart has no sign for this analysis.
            if (goesOn(e)) void tell((e as Error).message)
            throw e
          })
          .finally(() => (agentsPc = null))
      },
      onEvent: (cb) => {
        agentEvents.add(cb)
        return () => void agentEvents.delete(cb)
      },
      cancel: async (started) => {
        cancelRun = true
        // One shown from `job` is named by its start; without a name nothing is sent, as the PC may run another one by now.
        await (agentsPc ? agentsPc.cancel('agents.cancel') : started !== undefined ? pc('agents.cancel', started, undefined, jobPc) : Promise.resolve()).catch(() => {})
      },
      job: async () => {
        const { pcId } = usePcStatus.getState()
        try {
          const j = (await pc('agents.job', undefined, undefined, pcId)) as { running: AgentsJob | null; last: AgentsEnd | null; now: number }
          jobPc = pcId
          return j
        } catch {
          return { running: null, last: null, now: Date.now() }
        }
      },
      results: (symbol) => results(symbol),
      localModels: async () => null
    },
    // The own analysis runs on the PC, as TradingAgents above (a PC app before 1.2 answers unknown-op), or, without
    // such a PC, on this phone. `available` chooses the way and the panel shows it; every call below follows it.
    analysis: {
      available: async () => {
        let pcOld = false
        let pcFailed = false
        const route = await chooseRoute(
          !pcOff(),
          async () => {
            try {
              // Finds a PC that is gone within seconds; the calls waiting behind it then give up too (linkClient.ts).
              await pc('hello')
              pcFailed = (await pc('analysis.available')) !== true
              return !pcFailed
            } catch (e) {
              pcOld = (e as Error).message === 'unknown-op'
              pcFailed = !noAnswer(e)
              return false
            }
          }
        )
        const runs = await runsHere()
        // Nothing is awaited from here on: a run may start meanwhile, and its way stays.
        const shown = keptRoute(useAiRoute.getState().route, route, inFlight)
        useAiRoute.setState({ route: shown, pcOld, pcFailed, ...runs })
        return true
      },
      coverage: async (method, symbols) =>
        ownWay()
          ? (await ownRun()).ownCoverage(method, symbols, { ...stockSourceNow(), hasFinnhub: !!finnhub })
          : pcOff()
            ? []
            : ((await pc('analysis.coverage', { method, symbols }, 15_000)) as CoverageRow[]),
      peers: async (symbol) => {
        const gap = (reason: string) => ({ what: t('Ähnliche Firmen'), reason })
        if (ownWay()) return (await ownRun()).ownPeers(symbol, await ownOpts(() => false))
        if (pcOff()) return gap(t('PC nicht erreichbar'))
        const ask = ++peerAsks
        try {
          // The PC searches once at a time for a phone: the search for the value shown before may still be going on.
          for (let i = 0; ; i++) {
            try {
              return checkPreview(await pc('analysis.peers', { symbol }, 60_000))
            } catch (e) {
              if ((e as Error).message !== 'busy' || i >= 30) throw e
              await new Promise((ok) => setTimeout(ok, 2000))
              if (ask !== peerAsks) throw e
            }
          }
        } catch (e) {
          return gap((e as Error).message === 'unknown-op' ? t('Der PC kennt diese Analyse noch nicht') : t('Quelle hat nicht geantwortet'))
        }
      },
      run: async (req, shown = 'none') => {
        // The way shown at the click, never chosen again: a run shown as "on your PC" must not become a paid run here.
        const way = useAiRoute.getState()
        const path = runPath(way.route, pcOff(), way.pcOld, shown)
        if (path instanceof Error) throw path
        // Before anything else: a refused second run must not reset the first one's cancel or end its progress.
        if (inFlight) throw new Error(t('Es läuft bereits eine Analyse'))
        inFlight = path
        try {
          return await runOn(path, req)
        } finally {
          inFlight = null
        }
      },
      onStep: (cb) => {
        steps.add(cb)
        return () => void steps.delete(cb)
      },
      cancel: async () => {
        cancelOwn = true
        // By the run, not by the route shown now: a PC run keeps billing.
        await analysisPc?.cancel('analysis.cancel').catch(() => {})
      },
      list: async (symbol) => (await view()).list(symbol),
      listFolder: async (folderId) => (await view()).listFolder(folderId),
      book: async (kind) => (await view()).book(kind),
      settle: async (kind) => (await view()).settle(kind),
      giveUp: async (kind, id) => (await view()).giveUp(kind, id),
      onChanged: noop
    },
    // Phone access is the PC's side of the link; the phone pairs through src/mobile/link.ts instead.
    link: {
      status: notHere,
      setEnabled: notHere,
      startPairing: notHere,
      cancelPairing: notHere,
      copyPairing: notHere,
      taken: notHere,
      remove: notHere,
      setVpnHost: notHere,
      setAutostart: notHere,
      firewall: notHere,
      addFirewall: notHere,
      otherFirewalls: notHere,
      linuxFirewall: notHere,
      copyFirewall: notHere,
      onRequest: noop
    }
  }
}
