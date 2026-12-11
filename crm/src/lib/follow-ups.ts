/** Which reminder a follow-up is owed, if any: each step is sent once, in order; and a qualified lead's next one. */
import {
	msg,
	PlainDate,
	type CreateInput,
	type Id,
	type Instant,
	type LocalizedMessage,
	type Zone
} from '@norbital-ai/fuselage';
import { DateTime, Duration } from 'effect';

export type Step = 'before' | 'due' | 'overdue' | 'escalated';
export type ReminderOffset = '-1d' | '0d' | '1d' | '3d';
type Reminder = 'none' | Step;
const ORDER: readonly Reminder[] = ['none', 'before', 'due', 'overdue', 'escalated'];
const STEP_FOR_OFFSET: Readonly<Record<ReminderOffset, Step>> = {
	'-1d': 'before',
	'0d': 'due',
	'1d': 'overdue',
	'3d': 'escalated'
};
/** Days past due before a follow-up is escalated to whoever raised it. */
const ESCALATE_AFTER_DAYS = 3;

/** The reminder step for a time-trigger offset, or `null` when that step (or a later one) was already sent. */
export function reminderStep(offset: ReminderOffset, sent: Reminder): Step | null {
	const owed = STEP_FOR_OFFSET[offset];
	return ORDER.indexOf(owed) > ORDER.indexOf(sent) ? owed : null;
}

/**
 * The step owed on `today` (`YYYY-MM-DD`) for an open follow-up due on `due`, given the last step sent: the day before,
 * on the day, overdue from the day after, escalated `ESCALATE_AFTER_DAYS` days past due. `null` when nothing new is owed.
 * A follow-up created late skips the steps already past (one due today gets `due`, not `before` then `due`).
 */
export function reminderFor(due: string, today: string, sent: Reminder): Step | null {
	const late = Duration.toDays(
		DateTime.distance(DateTime.makeUnsafe(due), DateTime.makeUnsafe(today))
	);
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

/** The reminder's localized subject and body. */
export function reminderMail(
	step: Step,
	f: { title: string; due_on: string; about: string | null }
): { subject: LocalizedMessage; text: LocalizedMessage } {
	const label = f.about ? `${f.title} (${f.about})` : f.title;
	switch (step) {
		case 'before':
			return {
				subject: msg('notify.follow_up.subject.before', { title: f.title }),
				text: msg('notify.follow_up.body.before', { label })
			};
		case 'due':
			return {
				subject: msg('notify.follow_up.subject.due', { title: f.title }),
				text: msg('notify.follow_up.body.due', { label })
			};
		case 'overdue':
			return {
				subject: msg('notify.follow_up.subject.overdue', { title: f.title }),
				text: msg('notify.follow_up.body.overdue', { label, due_on: f.due_on })
			};
		case 'escalated':
			return {
				subject: msg('notify.follow_up.subject.escalated', { title: f.title }),
				text: msg('notify.follow_up.body.escalated', {
					label,
					due_on: f.due_on,
					days: ESCALATE_AFTER_DAYS
				})
			};
	}
}

/**
 * The follow-ups qualified leads are owed: one for each lead without an open follow-up, due `follow_up_days` after the
 * day (in `zone`) it was last touched, or today when that has passed or it was never touched; its owner is the lead's.
 */
export function leadFollowUps(
	leads: readonly {
		readonly id: Id<'companies'>;
		readonly name: string;
		readonly owner: Id<'sys_user'> | null;
		readonly follow_up_days: number;
	}[],
	touched: ReadonlyMap<Id<'companies'> | null, Instant | null>,
	open: ReadonlySet<Id<'companies'> | null>,
	today: PlainDate,
	zone: Zone
): CreateInput<'tasks'>[] {
	return leads.flatMap((lead) => {
		if (open.has(lead.id)) return [];
		const last = touched.get(lead.id) ?? null;
		const due =
			last === null
				? today
				: PlainDate.unsafe(
						DateTime.formatIsoDate(
							DateTime.add(DateTime.makeZonedUnsafe(last, { timeZone: zone }), {
								days: lead.follow_up_days
							})
						)
					);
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
