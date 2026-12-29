// Pure zero-runtime-dep follow-up reminder progression and lead follow-up scheduling service.
import { PlainDate } from '@norbital-ai/fuselage/pure';

export type Step = 'before' | 'due' | 'overdue' | 'escalated';
export type ReminderOffset = '-1d' | '0d' | '1d' | '3d';
export type Reminder = 'none' | Step;

const ORDER: readonly Reminder[] = ['none', 'before', 'due', 'overdue', 'escalated'];
const STEP_FOR_OFFSET: Readonly<Record<ReminderOffset, Step>> = {
	'-1d': 'before',
	'0d': 'due',
	'1d': 'overdue',
	'3d': 'escalated'
};

/** Days past due before a follow-up is escalated to whoever raised it. */
export const ESCALATE_AFTER_DAYS = 3;

const DAY_MS = 86_400_000;
const parseUtcDay = (iso: string): number => {
	const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
	return Date.UTC(y, m - 1, d);
};

/** The reminder step for a time-trigger offset, or `null` when that step (or a later one) was already sent. */
export function reminderStep(offset: ReminderOffset, sent: Reminder): Step | null {
	const owed = STEP_FOR_OFFSET[offset];
	return ORDER.indexOf(owed) > ORDER.indexOf(sent) ? owed : null;
}

/** The step owed on `today` (`YYYY-MM-DD`) for an open follow-up due on `due`, given the last step sent. */
export function reminderFor(due: string, today: string, sent: Reminder): Step | null {
	const late = Math.trunc((parseUtcDay(today) - parseUtcDay(due)) / DAY_MS);
	const owed: Step | null =
		late >= ESCALATE_AFTER_DAYS
			? 'escalated'
			: late >= 1
				? 'overdue'
				: late === 0
					? 'due'
					: late === -1
						? 'before'
						: null;
	return owed !== null && ORDER.indexOf(owed) > ORDER.indexOf(sent) ? owed : null;
}

/**
 * Pure planner for qualified lead follow-ups: one for each lead without an open follow-up, due
 * `follow_up_days` after the local calendar day it was last touched, or `today` when overdue or untouched.
 */
export function planLeadFollowUps<C extends string, U extends string>(
	leads: readonly {
		readonly id: C;
		readonly name: string;
		readonly owner: U | null;
		readonly follow_up_days: number;
	}[],
	touchedDay: ReadonlyMap<C | null, PlainDate | null>,
	open: ReadonlySet<C | null>,
	today: PlainDate
): {
	readonly kind: 'follow_up';
	readonly subject: string;
	readonly due_on: PlainDate;
	readonly owner: U | null;
	readonly company: C;
}[] {
	return leads.flatMap((lead) => {
		if (open.has(lead.id)) return [];
		const lastDay = touchedDay.get(lead.id) ?? null;
		const due = lastDay === null ? today : PlainDate.addDays(lastDay, lead.follow_up_days);
		return [
			{
				kind: 'follow_up' as const,
				subject: `Follow up ${lead.name}`,
				due_on: due < today ? today : due,
				owner: lead.owner,
				company: lead.id
			}
		];
	});
}
