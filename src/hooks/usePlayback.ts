import { useCallback, useEffect, useRef, useState } from 'react'

export const SPEEDS = [1, 2, 5] as const
export type Speed = (typeof SPEEDS)[number]

const BASE_INTERVAL_MS = 900

/** Index-based timeline playback over `length` steps. `onEnd` fires when auto-play reaches the last step. */
export function usePlayback(length: number, onEnd?: () => void) {
  const onEndRef = useRef(onEnd)
  onEndRef.current = onEnd
  const [index, setIndexRaw] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<Speed>(1)

  const clamp = useCallback((i: number) => Math.min(Math.max(i, 0), Math.max(length - 1, 0)), [length])
  const setIndex = useCallback((i: number) => setIndexRaw(clamp(i)), [clamp])

  // Keep the index valid when the timeline shrinks (filter toggled, new file).
  useEffect(() => setIndexRaw((i) => clamp(i)), [clamp])

  useEffect(() => {
    if (!playing) return
    if (index >= length - 1) {
      setPlaying(false)
      onEndRef.current?.()
      return
    }
    const t = setTimeout(() => setIndexRaw((i) => clamp(i + 1)), BASE_INTERVAL_MS / speed)
    return () => clearTimeout(t)
  }, [playing, index, length, speed, clamp])

  const toggle = useCallback(() => {
    setPlaying((p) => {
      // Pressing play at the end restarts from the beginning.
      if (!p && index >= length - 1) setIndexRaw(0)
      return !p
    })
  }, [index, length])

  /** Set the index for a timeline whose length is changing in the same update (the effect above re-clamps). */
  const setIndexForNewLength = useCallback((i: number) => setIndexRaw(Math.max(i, 0)), [])

  return { index, setIndex, setIndexForNewLength, playing, setPlaying, toggle, speed, setSpeed }
}
