import { model } from '@norbital-ai/fuselage';

export default model('leave_catalog_entry_day', {
	description: 'models.leave_catalog_entry_day.description',
	record_label: 'string(record.incurred_on)',
	fields: {
		leave_entry_id: {
			kind: 'ref',
			to: 'leave_catalog_entry',
			inverse: 'leave_catalog_entry_day',
			owned: true,
			on_delete: 'cascade'
		},
		incurred_on: { kind: 'date' },
		part: { kind: 'enum', values: ['AM', 'PM'] }
	},
	constraints: { slot: { unique: ['leave_entry_id', 'incurred_on', 'part'] } },
	queries: {
		default: {
			fields: 'all',
			// a person's leave days are found through the entry and its stint
			leave_entry_id: {
				fields: ['id', 'employment_id', 'catalog_code', 'payroll_run_id'],
				employment_id: { fields: ['employee_id'] }
			}
		},
		row: { fields: 'all' }
	},
	// a slot arrives and leaves through its leave, whose write checks the balance and posts to the ledger: no policy
	// grants these directly
	create: { fields: ['incurred_on', 'part'] },
	update: { fields: ['incurred_on', 'part'] },
	delete: {}
});
