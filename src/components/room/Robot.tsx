import { motion } from 'framer-motion'
import type { Mood } from '../../lib/describe'

const INK = '#18181b'
const SHELL = '#fffdf9'
const TANGERINE = '#ff5a1f'
const EMERALD = '#10b981'
const GLOW = '#f6f4ef'

const BULB: Record<Mood, string> = {
  idle: '#a8a29e',
  listening: GLOW,
  thinking: GLOW,
  talking: GLOW,
  working: TANGERINE,
  happy: EMERALD,
  presenting: EMERALD,
  dizzy: TANGERINE,
  alarmed: TANGERINE,
}

/*
 * Tracey's skeleton, in viewBox units (60 × 82). Every limb hangs from a joint on the torso:
 * each one sits in a <g> translated to its joint and is drawn downward from (0, 0), so the
 * limb's own top edge is the pivot. Framer Motion measures transform-origin from the limb's
 * bounding box, so originX 0.5 / originY 0 is exactly the shoulder or hip.
 */
const TORSO = { x: 15, y: 40, w: 30, h: 24 } // bottom edge at y 64
const SHOULDERS = [
  { side: 'left' as const, x: TORSO.x - 1.5, y: TORSO.y + 3 },
  { side: 'right' as const, x: TORSO.x + TORSO.w + 1.5, y: TORSO.y + 3 },
]
const HIPS = [
  { side: 'left' as const, x: 24, y: TORSO.y + TORSO.h - 2 },
  { side: 'right' as const, x: 36, y: TORSO.y + TORSO.h - 2 },
]
const LEG_LENGTH = 17.5 // feet land at y 79.5: the shadow, which sits on the floor line
const FLOOR_Y = 79.5

interface Props {
  mood: Mood
  walking: boolean
  /** Playback speed; quickens the little motions. */
  speed?: number
  className?: string
}

/** Face on the visor. Eyes centre on x 24.5 / 35.5, y 23.5; mouth sits at y 29. */
function Face({ mood }: { mood: Mood }) {
  const mouth = (d = 'M28 29.2 h4') => <path d={d} stroke={GLOW} strokeWidth="1.6" strokeLinecap="round" fill="none" />
  switch (mood) {
    case 'working': // >_<
      return (
        <g stroke={TANGERINE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M22 20.5 l4 3 l-4 3" />
          <path d="M38 20.5 l-4 3 l4 3" />
          {mouth()}
        </g>
      )
    case 'dizzy': // @_@
      return (
        <g stroke={TANGERINE} strokeWidth="1.5" fill="none">
          {[24.5, 35.5].map((cx) => (
            <motion.g key={cx} animate={{ rotate: 360 }} transition={{ duration: 1.1, repeat: Infinity, ease: 'linear' }}>
              <circle cx={cx} cy="23.5" r="3.6" />
              <path d={`M${cx + 1.6} 23.5 a1.6 1.6 0 1 1 -1.6 -1.6`} />
            </motion.g>
          ))}
          {mouth()}
        </g>
      )
    case 'alarmed': // O_O
      return (
        <g fill="none" stroke={GLOW} strokeWidth="1.8">
          <circle cx="24.5" cy="23" r="3.8" />
          <circle cx="35.5" cy="23" r="3.8" />
          <circle cx="24.5" cy="23" r="1" fill={GLOW} />
          <circle cx="35.5" cy="23" r="1" fill={GLOW} />
          <ellipse cx="30" cy="29.6" rx="1.4" ry="1.1" />
        </g>
      )
    case 'happy':
    case 'presenting': // ^_^
      return (
        <g stroke={EMERALD} strokeWidth="2" strokeLinecap="round" fill="none">
          <path d="M21.5 25 q3 -4.5 6 0" />
          <path d="M32.5 25 q3 -4.5 6 0" />
          {mouth('M27.5 28.6 q2.5 2 5 0')}
        </g>
      )
    case 'thinking':
      return (
        <g>
          <rect x="23" y="19.2" width="4" height="4" rx="1.6" fill={GLOW} />
          <rect x="34" y="19.2" width="4" height="4" rx="1.6" fill={GLOW} />
          {mouth('M28.5 29 h3')}
        </g>
      )
    default: // idle, listening, talking: soft eyes that blink
      return (
        <g>
          <motion.g fill={GLOW} animate={{ scaleY: [1, 1, 0.1, 1, 1] }} transition={{ duration: 3.6, times: [0, 0.88, 0.91, 0.94, 1], repeat: Infinity }}>
            <rect x="22.5" y="20" width="4.5" height="7" rx="2.2" />
            <rect x="33" y="20" width="4.5" height="7" rx="2.2" />
          </motion.g>
          {mood === 'talking' && (
            <motion.rect y="28.4" height="2" rx="1" fill={GLOW} animate={{ width: [2, 6, 3, 6, 2], x: [29, 27, 28.5, 27, 29] }} transition={{ duration: 0.55, repeat: Infinity }} />
          )}
        </g>
      )
  }
}

export function Robot({ mood, walking, speed = 1, className = 'h-[84px] w-[62px]' }: Props) {
  const bulb = BULB[mood]
  const busy = mood === 'working'
  const stride = 0.36 / Math.sqrt(speed)

  // Whole-body motion: squash-and-stretch while walking, a shake when alarmed, slow breathing otherwise.
  const body = walking
    ? { scaleY: [1, 0.9, 1.06, 1], scaleX: [1, 1.08, 0.96, 1], y: [0, 0, -5, 0], x: 0 }
    : mood === 'alarmed'
      ? { x: [0, -3, 3, -2, 2, 0], scaleY: 1, scaleX: 1, y: 0 }
      : mood === 'happy' || mood === 'presenting'
        ? { y: [0, -5, 0], scaleY: [1, 1.04, 1], scaleX: 1, x: 0 }
        : { scaleY: [1, 1.025, 1], scaleX: [1, 0.99, 1], y: 0, x: 0 }
  const bodyTransition = walking
    ? { duration: stride, repeat: Infinity, ease: 'easeInOut' as const }
    : mood === 'alarmed'
      ? { duration: 0.42, repeat: 2 }
      : mood === 'happy' || mood === 'presenting'
        ? { duration: 0.5, repeat: 1, ease: 'easeOut' as const }
        : { duration: 3.2, repeat: Infinity, ease: 'easeInOut' as const }

  // Shoulder angles in degrees. Positive turns clockwise: the left arm swings outward, the right arm inward.
  const armAngle = (side: 'left' | 'right'): number | number[] => {
    const out = side === 'left' ? 1 : -1 // multiply to swing away from the body
    if (mood === 'presenting') return out * 150 // both hands up, holding the receipt
    if (mood === 'alarmed') return out * 120
    if (busy) return side === 'left' ? [-24, -38, -24] : [24, 38, 24] // hands in front, typing
    if (mood === 'happy') return side === 'right' ? [-140, -165, -140] : 0 // a wave
    if (walking) return side === 'left' ? [-16, 16, -16] : [16, -16, 16]
    return out * 4
  }

  const legAngle = (side: 'left' | 'right'): number | number[] => (walking ? (side === 'left' ? [16, -16, 16] : [-16, 16, -16]) : 0)

  return (
    <motion.div className={className} style={{ originY: 1 }} animate={body} transition={bodyTransition}>
      <svg viewBox="0 0 60 82" className="h-full w-full overflow-visible" aria-hidden>
        <g>
          <ellipse cx="30" cy={FLOOR_Y} rx="16" ry="2.4" fill={INK} opacity="0.14" />

          {/* Legs, hanging from the hips (drawn first so the torso covers the joints) */}
          {HIPS.map(({ side, x, y }) => {
            const a = legAngle(side)
            return (
              <g key={side} transform={`translate(${x} ${y})`}>
                <motion.g
                  style={{ originX: 0.5, originY: 0 }}
                  animate={{ rotate: a }}
                  transition={Array.isArray(a) ? { duration: stride * 2, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }}
                >
                  <rect x="-3" y="0" width="6" height={LEG_LENGTH} rx="3" fill={SHELL} stroke={INK} strokeWidth="2" />
                </motion.g>
              </g>
            )
          })}

          {/* Arms, hanging from the shoulders */}
          {SHOULDERS.map(({ side, x, y }) => {
            const a = armAngle(side)
            const loop = Array.isArray(a)
            return (
              <g key={side} transform={`translate(${x} ${y})`}>
                <motion.g
                  style={{ originX: 0.5, originY: 0 }}
                  animate={{ rotate: a }}
                  transition={
                    loop
                      ? { duration: busy ? 0.16 / speed + 0.08 : mood === 'happy' ? 0.35 : stride * 2, repeat: Infinity, delay: side === 'right' ? 0.08 : 0 }
                      : { type: 'spring', stiffness: 260, damping: 16 }
                  }
                >
                  <rect x="-2.25" y="0" width="4.5" height="15" rx="2.2" fill={SHELL} stroke={INK} strokeWidth="2" />
                  <circle cx="0" cy="17" r="2.8" fill={SHELL} stroke={INK} strokeWidth="2" />
                </motion.g>
              </g>
            )
          })}

          {/* Torso */}
          <rect x={TORSO.x} y={TORSO.y} width={TORSO.w} height={TORSO.h} rx="7" fill={SHELL} stroke={INK} strokeWidth="2.2" />
          <path d="M21 47 h18" stroke={INK} strokeWidth="2" strokeLinecap="round" />
          <motion.circle
            cx="30"
            cy="56"
            r="3"
            fill={bulb === GLOW ? INK : bulb}
            animate={{ opacity: busy ? [1, 0.35, 1] : 1 }}
            transition={{ duration: 0.45, repeat: busy ? Infinity : 0 }}
          />
          <rect x="26.5" y="36.5" width="7" height="4.5" fill={SHELL} stroke={INK} strokeWidth="2" />

          {/* Head, pivoting at the neck (bottom centre of its box) */}
          <motion.g
            style={{ originX: 0.5, originY: 1 }}
            animate={mood === 'thinking' ? { rotate: [-5, 5, -5] } : mood === 'listening' ? { rotate: -7 } : { rotate: 0 }}
            transition={{ duration: 2.4, repeat: mood === 'thinking' ? Infinity : 0 }}
          >
            <line x1="30" y1="5" x2="30" y2="11" stroke={INK} strokeWidth="2.2" />
            <motion.circle
              cx="30"
              cy="4"
              r="3.4"
              fill={bulb === GLOW ? SHELL : bulb}
              stroke={INK}
              strokeWidth="2"
              animate={{ scale: mood === 'alarmed' || mood === 'dizzy' ? [1, 1.35, 1] : 1 }}
              transition={{ duration: 0.5, repeat: Infinity }}
            />
            <rect x="10.5" y="10.5" width="39" height="27.5" rx="9" fill={SHELL} stroke={INK} strokeWidth="2.2" />
            <rect x="15" y="15.5" width="30" height="17.5" rx="6" fill={INK} />
            <Face mood={mood} />
          </motion.g>
        </g>
      </svg>
    </motion.div>
  )
}
