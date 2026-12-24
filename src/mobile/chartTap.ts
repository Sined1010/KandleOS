/**
 * Tells a tap (one finger, still, short) from moving, zooming, holding and stopping the rolling chart. For closing what
 * is open beside the chart; what lies on the chart takes its taps through renderer/src/lib/chartTap.ts.
 */
export function createChartTap() {
  const down = new Set<number>()
  let start: { id: number; x: number; y: number; t: number } | null = null
  let trail: { x: number; t: number }[] = [] // where one finger was in the last 50 ms
  let roll = { speed: 0, t: 0 } // px per ms the chart was let go with
  return {
    down(id: number, x: number, y: number, t: number) {
      // lightweight-charts rolls on after a swipe, slowing by 0.3 % per ms, until a finger stops it. While it rolls out
      // slowly (below 0.1 px per ms), the finger aims already and the tap counts.
      const rolling = roll.speed * 0.997 ** (t - roll.t) > 0.1
      roll = { speed: 0, t }
      trail = []
      // A second finger is zooming: no tap until all are up again.
      start = down.size || rolling ? null : { id, x, y, t }
      down.add(id)
    },
    move(id: number, x: number, y: number, t: number) {
      if (down.size === 1 && down.has(id)) trail = [...trail.filter((p) => t - p.t <= 50), { x, t }]
      if (start?.id === id && Math.hypot(x - start.x, y - start.y) > 10) start = null
    },
    /** True when this finger's lifting ends a tap. */
    up(id: number, t: number): boolean {
      down.delete(id)
      const tap = start?.id === id && t - start.t < 500
      const [from, to] = [trail[0], trail.at(-1)]
      // Below 0.2 px per ms, or resting before it lifts, the finger leaves the chart still.
      const speed = from && to && to.t > from.t && t - to.t <= 50 ? Math.abs(to.x - from.x) / (to.t - from.t) : 0
      roll = { speed: speed < 0.2 ? 0 : speed, t }
      trail = []
      start = null
      return tap
    },
    cancel(id: number) {
      down.delete(id)
      start = null
    }
  }
}
