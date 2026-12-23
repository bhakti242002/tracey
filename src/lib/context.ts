import type { TraceStep } from '../parsers'

/**
 * Context the agent is carrying at each step: the most recent API call's total.
 * Steps without their own call (tool results, prompts) inherit it, so the meter never drops to zero mid-session.
 */
export function contextAt(steps: TraceStep[]): number[] {
  let last = 0
  return steps.map((s) => (last = s.tokens?.total ?? last))
}
