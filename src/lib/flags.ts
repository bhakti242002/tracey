import type { FlagType } from '../parsers'

export const FLAG_LABEL: Record<FlagType, string> = {
  THRASH_LOOP: 'Thrash loop',
  FAILED_RUN: 'Failed run',
  WASTED_READ: 'Wasted read',
  CONTEXT_BLOAT: 'Context bloat',
}
