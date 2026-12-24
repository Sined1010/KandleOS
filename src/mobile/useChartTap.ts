import { useEffect, useRef } from 'react'
import { createChartTap } from './chartTap'

/** Calls `onTap` when the chart is tapped; its buttons and fields, moving, zooming and stopping the rolling chart do not count. */
export function useChartTap(onTap: () => void): void {
  const cb = useRef(onTap)
  cb.current = onTap
  useEffect(() => {
    const main = document.querySelector('main')!
    const tap = createChartTap()
    const off = new AbortController()
    // Capturing: the chart's own parts stop some of these events.
    const o = { capture: true, signal: off.signal }
    main.addEventListener('pointerdown', (e) => !(e.target as Element).closest('button, input, select, textarea, a, [role="dialog"]') && tap.down(e.pointerId, e.clientX, e.clientY, e.timeStamp), o)
    main.addEventListener('pointermove', (e) => tap.move(e.pointerId, e.clientX, e.clientY, e.timeStamp), o)
    main.addEventListener('pointerup', (e) => tap.up(e.pointerId, e.timeStamp) && cb.current(), o)
    main.addEventListener('pointercancel', (e) => tap.cancel(e.pointerId), o)
    return () => off.abort()
  }, [])
}
