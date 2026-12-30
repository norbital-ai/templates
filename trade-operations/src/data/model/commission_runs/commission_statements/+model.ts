import { model } from '@norbital-ai/fuselage';

/** What one salesperson is paid by a run, in one currency. */
export default model('commission_statements', {
	description: 'models.commission_statements.description',
	record_label: 'record.owner.name',
	fields: {
		run: { kind: 'ref', to: 'commission_runs', inverse: 'statements', owned: true },
		owner: { kind: 'ref', to: 'sys_user' },
		currency: { kind: 'currency' },
		// invoices that earned something, or gave something back, in the month
		invoices: { kind: 'int', min: 0, default: 0 },
		earned: { kind: 'money', currency: 'currency', default: '0' },
		// what closed months have come to since, less what was paid for them, and the exceptions agreed to
		adjustments: { kind: 'money', currency: 'currency', default: '0' },
		// what the run before could not take back
		carried_in: { kind: 'money', currency: 'currency', default: '0' },
		// never less than nothing: what would take it below is carried to the next run
		amount: { kind: 'money', currency: 'currency', default: '0' },
		carried_out: { kind: 'money', currency: 'currency', default: '0' },
		// what someone who has left still owes, for Finance to recover outside commission
		to_recover: { kind: 'money', currency: 'currency', default: '0' },
		// invoice lines left out until they can be worked out; the run after that pays them
		unresolved: { kind: 'int', min: 0, default: 0 }
	},
	queries: {
		default: {
			fields: 'all',
			owner: { fields: ['name'] },
			run: { fields: ['number', 'kind', 'period', 'status'], closings: { fields: ['id'] } }
		},
		row: { fields: 'all' }
	},
	constraints: {
		one_statement_a_run: { unique: ['run', 'owner', 'currency'] },
		pays_or_carries: { check: { amount: { gte: '0' }, carried_out: { lte: '0' } } }
	},
	indexes: { by_owner: { on: ['owner', 'currency'] } }
});
