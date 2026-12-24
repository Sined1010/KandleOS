import { useRef, type ComponentProps } from 'react'
import { swallowClick } from './pressLogic'
import { useLongPress } from './useLongPress'

/**
 * A button that acts on lifting the finger, not on the browser's click: Android drops the first click after a swipe
 * (pressLogic.ts). Holding acts like a tap. `opens`: the tap brings something up under the finger, which the click that
 * follows must not hit.
 */
export default function Tap({ onTap, opens, disabled, ...rest }: { onTap(button: HTMLElement): void; opens?: boolean } & Omit<ComponentProps<'button'>, 'ref'>) {
  const ref = useRef<HTMLButtonElement>(null)
  const act = () => {
    if (disabled) return
    if (opens) swallowClick(document, ref.current!)
    onTap(ref.current!)
  }
  return <button type="button" {...rest} ref={ref} {...useLongPress(act, act)} disabled={disabled} />
}
