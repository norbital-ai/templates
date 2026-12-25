import { model } from '@norbital-ai/fuselage';

/** What the warnings have told people about and still holds, so nobody is told the same thing twice. */
export default model('check_alerts', {
	description: 'models.check_alerts.description',
	record_label: "record.check + ' · ' + record.subject",
	fields: {
		check: {
			kind: 'enum',
			values: ['short', 'reserved_short', 'old_stock', 'old_money', 'unprepaid']
		},
		// a delivery, a reservation, a lot, an invoice or an order, as its check names it
		subject: { kind: 'text' },
		// the age limit it had passed when last told: a further one is told again. 0 for what has none
		stage: { kind: 'text' }
	},
	queries: { default: { fields: 'all' } },
	constraints: { one_per_subject: { unique: ['check', 'subject'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: ['stage'] },
	delete: {}
});
