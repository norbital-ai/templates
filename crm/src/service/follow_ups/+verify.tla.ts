// Direct-import formal verification of stateful strictly-monotonic follow-up reminder progression
// and qualified lead follow-up scheduling (open-task exclusion, overdue clamping to today, untouched default).
import { PlainDate } from '@norbital-ai/fuselage/pure';
import {
	planLeadFollowUps,
	reminderFor,
	reminderStep,
	type Reminder,
	type ReminderOffset
} from './+service.js';

type DayStr = '2026-06-08' | '2026-06-09' | '2026-06-10' | '2026-06-11' | '2026-06-13';

const ORDER: readonly Reminder[] = ['none', 'before', 'due', 'overdue', 'escalated'];

let sentReminder: Reminder = 'none';
let prevReminderIdx = 0;
let today: DayStr = '2026-06-08';
let reminderRegressed = false;

export function advanceByDay(nextDay: DayStr) {
	today = nextDay;
	const next = reminderFor('2026-06-10', nextDay, sentReminder);
	if (next !== null) {
		const idx = ORDER.indexOf(next);
		if (idx <= ORDER.indexOf(sentReminder)) reminderRegressed = true;
		prevReminderIdx = ORDER.indexOf(sentReminder);
		sentReminder = next;
	}
}

export function advanceByOffset(offset: ReminderOffset) {
	const next = reminderStep(offset, sentReminder);
	if (next !== null) {
		const idx = ORDER.indexOf(next);
		if (idx <= ORDER.indexOf(sentReminder)) reminderRegressed = true;
		prevReminderIdx = ORDER.indexOf(sentReminder);
		sentReminder = next;
	}
}

/** Follow-up reminders advance strictly monotonically and lead follow-ups clamp overdue dates and skip open leads. */
export function followUpRemindersStrictlyMonotonic() {
	if (reminderRegressed) return false;
	const curIdx = ORDER.indexOf(sentReminder);
	if (curIdx < prevReminderIdx) return false;
	const next = reminderFor('2026-06-10', today, sentReminder);
	if (next !== null && ORDER.indexOf(next) <= curIdx) return false;

	const todayDate = PlainDate.unsafe(today);
	const touchedDate = PlainDate.make('2026-06-07');
	const planned = planLeadFollowUps(
		[
			{ id: 'c1', name: 'Acme', owner: 'u1', follow_up_days: 3 },
			{ id: 'c2', name: 'Beta', owner: null, follow_up_days: 3 },
			{ id: 'c3', name: 'Gamma', owner: 'u2', follow_up_days: 3 }
		],
		new Map([
			['c1', touchedDate],
			['c2', null],
			['c3', touchedDate]
		]),
		new Set(['c3']),
		todayDate
	);
	if (planned.length !== 2) return false;
	if (planned.some((p) => p.company === 'c3')) return false;
	// Due date is never before today
	if (planned.some((p) => p.due_on < todayDate)) return false;
	const c1 = planned.find((p) => p.company === 'c1');
	const expectedC1 =
		PlainDate.make('2026-06-10') < todayDate ? todayDate : PlainDate.make('2026-06-10');
	return c1 !== undefined && c1.due_on === expectedC1;
}
