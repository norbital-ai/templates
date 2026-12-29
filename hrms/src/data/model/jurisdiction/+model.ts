import { model } from '@norbital-ai/fuselage';
import { ALWAYS } from '../../../service/dated/+service.js';
import { closedUnder } from '../payroll_run/service/refusals.js';

export default model('jurisdiction', {
	description: 'models.jurisdiction.description',
	icon: 'lucide:scale',
	record_label: 'record.name',
	fields: {
		code: { kind: 'text' },
		name: { kind: 'text' },
		/** The day this record's facts are true as of: correcting one works out every month from it again. */
		true_as_of: { kind: 'date', default: ALWAYS },
		currency: { kind: 'currency' },
		timezone: { kind: 'text', format: 'zone' },
		tax_year_start_month: { kind: 'int', min: 1, max: 12 }
	},
	constraints: { code: { unique: ['code'] } },
	queries: { default: { fields: 'all' } },
	create: {
		fields: ['code', 'name', 'true_as_of', 'currency', 'timezone', 'tax_year_start_month']
	},
	update: {
		fields: ['name', 'true_as_of', 'currency', 'timezone', 'tax_year_start_month'],
		transform: function* (changes, ctx) {
			// closed payslips are amounts in the law's currency
			const moved = changes.filter(({ before, after }) => after.currency !== before.currency);
			if (
				moved.length > 0 &&
				(yield* closedUnder(ctx.query, {
					entity_id: { is: { settings_code: { in: moved.map(({ before }) => before.code) } } }
				}))
			)
				return yield* ctx.refuse('errors.jurisdiction_paid_keeps');
			return changes.map(({ set }) => set);
		}
	}
});
