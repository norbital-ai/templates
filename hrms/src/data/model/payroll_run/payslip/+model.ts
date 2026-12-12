import { model } from '@norbital-ai/fuselage';
import { tap } from '../../jurisdiction/service/registrations.js';

export default model('payslip', {
	description: 'models.payslip.description',
	record_label:
		"(has(record.employee_id.name) ? record.employee_id.name + ' · ' : '') + (record.period != null ? record.period : '')",
	fields: {
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'payslips',
			on_delete: 'cascade'
		},
		employee_id: { kind: 'ref', to: 'employee_profile', inverse: 'payslips' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'payslips' },
		entity_id: { kind: 'ref', to: 'entity' },
		basic_earnings: { kind: 'decimal', scale: 12, optional: true },
		gross_earnings: { kind: 'decimal', scale: 12, optional: true },
		net_pay: { kind: 'decimal', scale: 12 },
		total_deductions: { kind: 'decimal', scale: 12, min: 0 },
		employer_cost: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		period: { kind: 'text', optional: true },
		ordinary_wages: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		employee_statutory: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		tax_withheld: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		breakdown: {
			kind: 'json',
			shape: { kind: 'record', of: { kind: 'json' } },
			default: {}
		}
	},
	constraints: { run_person: { unique: ['payroll_run_id', 'employee_id', 'entity_id'] } },
	outputs: {
		default: {
			fields: 'all',
			employment_id: {
				fields: 'all',
				employee_id: { fields: ['name', 'identity_number'] },
				terms: { fields: 'all' }
			},
			// a person's payslips are found by any of their stints
			employee_id: { fields: ['name', 'user_id'], employment: { fields: ['id'] } },
			payroll_run_id: { fields: 'all' },
			// the payslip's law and currency are those of its company's jurisdiction
			entity_id: { fields: ['settings_code'] }
		}
	},
	create: {
		fields: [
			'payroll_run_id',
			'employee_id',
			'employment_id',
			'entity_id',
			'basic_earnings',
			'gross_earnings',
			'net_pay',
			'total_deductions',
			'employer_cost',
			'period',
			'ordinary_wages',
			'employee_statutory',
			'tax_withheld',
			'breakdown'
		],
		// A run creates its complete set of slips in the same write. Even an
		// administrator cannot append a new person to an already paid run.
		transform: function* (changes, ctx) {
			const ids = [...new Set(changes.map(({ after }) => after.payroll_run_id))];
			const { payroll_run } = yield* ctx.query({
				payroll_run: { where: { id: { in: ids }, state: { eq: 'PAID' } }, fields: ['id'], limit: 1 }
			});
			const paid = payroll_run.rows[0];
			if (paid)
				return yield* ctx.refuse('errors.payslip_paid_run', {
					row: changes.findIndex(({ after }) => after.payroll_run_id === paid.id)
				});
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'payslip',
				changes.map(({ after }) => ({ after }))
			);
		}
	}
});
