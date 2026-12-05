import { model } from '@norbital-ai/fuselage';
import { guardSeal } from '../../entry/service/entries.js';

export default model('pay_amendment', {
	description:
		'One paid pay period of one person to work out again. A record of a paid period that is corrected leaves this row in the same write; the next run that pays the person carries the difference and takes the row.',
	icon: 'lucide:history',
	record_label:
		"(has(record.employee_id.name) ? record.employee_id.name + ' · ' : '') + record.period",
	fields: {
		employee_id: { kind: 'ref', to: 'employee_profile', inverse: 'pay_amendments' },
		pay_group_id: {
			kind: 'ref',
			to: 'pay_group',
			// with the period, the one paid run to work out again
			on_delete: 'restrict'
		},
		period: { kind: 'text' },
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'amendments',
			optional: true,
			// empty is open; a run that is deleted unpaid opens its rows again
			on_delete: 'set_null'
		}
	},
	constraints: {
		// one open row a person and period, however many corrections
		open_period: {
			unique: ['employee_id', 'pay_group_id', 'period'],
			where: { payroll_run_id: { is_null: true } }
		}
	},
	outputs: {
		default: {
			fields: 'all',
			// a person's amendment rows are found by any of their stints
			employee_id: { fields: ['name'], employment: { fields: ['id'] } },
			pay_group_id: { fields: ['name', 'entity_id'] },
			payroll_run_id: { fields: ['run_number', 'period', 'state'] }
		}
	},
	create: {
		fields: ['employee_id', 'pay_group_id', 'period'],
		// only the write that corrects a paid period leaves a row: nobody keys one
		transform: function* (_changes, ctx) {
			return yield* ctx.refuse('errors.pay_amendment_carried_only');
		}
	},
	update: {
		fields: ['payroll_run_id'],
		transform: function* (changes, ctx) {
			yield* guardSeal(ctx, changes);
			return changes.map((change) => change.set);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			// only an open deferred amendment whose originating draft ON_CYCLE run was deleted may be removed
			if (changes.some(({ before }) => before.payroll_run_id != null))
				return yield* ctx.refuse('errors.pay_amendment_cannot_delete');
			const groupIds = [...new Set(changes.map(({ before }) => before.pay_group_id))];
			const { payroll_run } = yield* ctx.query({
				payroll_run: {
					where: { pay_group_id: { in: groupIds }, kind: { eq: 'ON_CYCLE' } },
					fields: ['pay_group_id', 'period'],
					limit: 10000
				}
			});
			const existing = new Set(payroll_run.rows.map((row) => `${row.pay_group_id}/${row.period}`));
			if (changes.some(({ before }) => existing.has(`${before.pay_group_id}/${before.period}`)))
				return yield* ctx.refuse('errors.pay_amendment_cannot_delete');
		}
	}
});
