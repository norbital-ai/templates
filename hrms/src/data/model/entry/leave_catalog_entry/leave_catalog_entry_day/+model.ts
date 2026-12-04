import { model } from '@norbital-ai/fuselage';
import { guardSeal } from '../../service/entries.js';

export default model('leave_catalog_entry_day', {
	description:
		'One leave slot: a dated half-day. A payroll run stamps payroll_run_id when it prices the slot. A slot is corrected where it stands; when its period is paid, the next run carries the difference.',
	record_label: 'string(record.incurred_on)',
	fields: {
		leave_entry_id: {
			kind: 'ref',
			to: 'leave_catalog_entry',
			inverse: 'leave_catalog_entry_day',
			owned: true,
			on_delete: 'cascade'
		},
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'leave_day',
			optional: true,
			on_delete: 'set_null'
		},
		incurred_on: { kind: 'date' },
		part: { kind: 'enum', values: ['AM', 'PM'] }
	},
	constraints: { slot: { unique: ['leave_entry_id', 'incurred_on', 'part'] } },
	outputs: {
		default: {
			fields: 'all',
			// a person's leave days are found through the entry and its stint
			leave_entry_id: {
				fields: ['id', 'employment_id', 'catalog_code', 'payroll_run_id'],
				employment_id: { fields: ['employee_id'] }
			},
			payroll_run_id: { fields: ['id', 'period', 'state'] }
		}
	},
	// a slot arrives and leaves through its leave, whose write checks the balance and posts to the ledger: no policy
	// grants these directly
	create: { fields: ['incurred_on', 'part'] },
	update: {
		fields: ['payroll_run_id'],
		transform: function* (changes, ctx) {
			yield* guardSeal(ctx, changes);
			return changes.map((change) => change.set);
		}
	},
	delete: {}
});
