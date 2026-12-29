// Thin Fuselage localization and zoned calendar adapter for follow-up reminders.
import {
	msg,
	PlainDate,
	type CreateInput,
	type Id,
	type Instant,
	type LocalizedMessage,
	type Zone
} from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { ESCALATE_AFTER_DAYS, planLeadFollowUps, type Step } from './+service.js';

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
	const touchedDay = new Map<Id<'companies'> | null, PlainDate | null>();
	for (const [id, last] of touched) {
		touchedDay.set(
			id,
			last === null
				? null
				: PlainDate.unsafe(
						DateTime.formatIsoDate(DateTime.makeZonedUnsafe(last, { timeZone: zone }))
					)
		);
	}
	return planLeadFollowUps(leads, touchedDay, open, today);
}
