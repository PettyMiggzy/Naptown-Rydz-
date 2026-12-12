import type { TncPeriod, TripStatus } from './types';

export type Actor = 'DRIVER' | 'RIDER';

interface Transition {
  to: TripStatus;
  by: Actor[];
}

/** Mirrors public.advance_trip() / cancel_trip() in the database. */
export const TRANSITIONS: Record<TripStatus, Transition[]> = {
  ACCEPTED: [
    { to: 'ARRIVED_AT_PICKUP', by: ['DRIVER'] },
    { to: 'CANCELLED', by: ['DRIVER', 'RIDER'] },
  ],
  ARRIVED_AT_PICKUP: [
    { to: 'IN_PROGRESS', by: ['DRIVER'] },
    { to: 'CANCELLED', by: ['DRIVER', 'RIDER'] },
  ],
  IN_PROGRESS: [{ to: 'COMPLETED', by: ['DRIVER'] }],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransition(from: TripStatus, to: TripStatus, actor: Actor): boolean {
  return TRANSITIONS[from].some((t) => t.to === to && t.by.includes(actor));
}

export function nextStatuses(from: TripStatus, actor: Actor): TripStatus[] {
  return TRANSITIONS[from].filter((t) => t.by.includes(actor)).map((t) => t.to);
}

export function isTerminal(s: TripStatus): boolean {
  return s === 'COMPLETED' || s === 'CANCELLED';
}

/** Insurance period in force for a trip status; null once the trip is over. */
export function periodForStatus(s: TripStatus): TncPeriod | null {
  switch (s) {
    case 'ACCEPTED':
    case 'ARRIVED_AT_PICKUP':
      return 2;
    case 'IN_PROGRESS':
      return 3;
    default:
      return null;
  }
}
