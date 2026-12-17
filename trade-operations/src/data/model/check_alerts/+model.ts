import { model } from '@norbital-ai/fuselage';

/** What the daily checks have told people about and still holds, so nobody is told the same thing twice. */
export default model('check_alerts', {
	description: 'models.check_alerts.description',
	record_label: "record.check + ' · ' + record.subject",
	fields: {
		check: {
			kind: 'enum',
			values: ['reminder', 'clash_now', 'clash_coming', 'old_stock', 'old_money']
		},
		// a delivery, a product, a lot or an invoice, as its check names it
		subject: { kind: 'text' },
		// how far it had gone when last told: a date or an age limit; going further is told again
		stage: { kind: 'text' }
	},
	outputs: { default: { fields: 'all' } },
	constraints: { one_per_subject: { unique: ['check', 'subject'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: ['stage'] },
	delete: {}
});
