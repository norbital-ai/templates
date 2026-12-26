import { Effect } from 'effect';
import { type EffectCtx, model, type Row } from '@norbital-ai/fuselage';

const projectEntries = Effect.fnUntraced(function* (
	rows: readonly Row<'calendar_entries'>[],
	ctx: Pick<EffectCtx, 'schedule'>
) {
	if (rows.length > 0)
		yield* ctx.schedule('sync_calendar_activities', { ids: rows.map((row) => row.id) });
});

/** Every source event is retained, including unmatched events and cancellations. End dates are exclusive. */
export default model('calendar_entries', {
	description: 'models.calendar_entries.description',
	icon: 'lucide:calendar-days',
	record_label: 'record.subject',
	fields: {
		calendar_id: { kind: 'text', hidden: true },
		external_id: { kind: 'text', hidden: true },
		subject: { kind: 'text' },
		description: { kind: 'text', optional: true },
		location: { kind: 'text', optional: true },
		web_url: { kind: 'text', optional: true },
		event_status: { kind: 'enum', values: ['confirmed', 'tentative', 'cancelled'] },
		start_at: { kind: 'instant', optional: true },
		end_at: { kind: 'instant', optional: true },
		start_on: { kind: 'date', optional: true },
		end_on: { kind: 'date', optional: true },
		start_zone: { kind: 'text', optional: true },
		end_zone: { kind: 'text', optional: true },
		etag: { kind: 'text', optional: true, hidden: true },
		norbital_activity: { kind: 'text', optional: true, hidden: true },
		organizer_email: { kind: 'text', optional: true, hidden: true },
		attendee_emails: { kind: 'text', many: true, optional: true, hidden: true },
		account: {
			kind: 'ref',
			to: 'sys_integration',
			where: { integration: { eq: 'google_calendar' } }
		},
		source_user: { kind: 'ref', to: 'sys_user' }
	},
	constraints: {
		one_entry_per_event: { unique: ['account', 'calendar_id', 'external_id'], import_key: true }
	},
	indexes: {
		by_user_start_at: { on: ['source_user', 'start_at'] },
		by_user_start_on: { on: ['source_user', 'start_on'] },
		by_event: { on: ['calendar_id', 'external_id'] },
		by_organizer_email: { on: ['organizer_email'] },
		find: { text: ['subject', 'description', 'location'] }
	},
	queries: {
		default: 'all',
		// a calendar's month
		calendar: {
			fields: ['subject', 'event_status', 'start_at', 'end_at', 'start_on', 'end_on', 'source_user']
		},
		// which event an entry holds, and the addresses it names
		event: {
			fields: ['account', 'calendar_id', 'external_id', 'organizer_email', 'attendee_emails']
		}
	},
	create: {
		fields: 'all',
		effect: function* (changes, ctx) {
			yield* projectEntries(
				changes.map(({ after }) => after),
				ctx
			);
		}
	},
	update: {
		fields: 'all',
		effect: function* (changes, ctx) {
			yield* projectEntries(
				changes.flatMap((change) =>
					change.changed(
						'subject',
						'description',
						'location',
						'start_at',
						'end_at',
						'start_on',
						'end_on',
						'event_status',
						'etag',
						'norbital_activity',
						'organizer_email',
						'attendee_emails'
					)
						? [change.after]
						: []
				),
				ctx
			);
		}
	}
});
