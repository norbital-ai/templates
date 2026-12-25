import { model } from '@norbital-ai/fuselage';

export default model('payslip', {
	description: 'models.payslip.description',
	record_label:
		"(has(record.employee_id.name) ? record.employee_id.name + ' · ' : '') + record.payroll_run_id.period",
	fields: {
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'payslips',
			// a run writes its own payslips whole
			owned: true
		},
		employee_id: { kind: 'ref', to: 'employee_profile', inverse: 'payslips' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'payslips' },
		basic_earnings: { kind: 'decimal', scale: 12, optional: true },
		gross_earnings: { kind: 'decimal', scale: 12, optional: true },
		net_pay: { kind: 'decimal', scale: 12, default: 0 },
		total_deductions: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		employer_cost: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		employee_statutory: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		tax_withheld: { kind: 'decimal', scale: 12, min: 0, default: 0 },
		breakdown: {
			kind: 'json',
			shape: { kind: 'record', of: { kind: 'json' } },
			default: {}
		}
	},
	constraints: { run_person: { unique: ['payroll_run_id', 'employee_id'] } },
	queries: {
		default: {
			fields: 'all',
			employment_id: {
				fields: 'all',
				employee_id: { fields: ['name', 'identity_number'] },
				terms: { fields: 'all' }
			},
			// a person's payslips are found by any of their stints
			employee_id: { fields: ['name', 'user_id'], employment: { fields: ['id'] } },
			// the payslip's law and currency are those of its run's company
			payroll_run_id: { fields: 'all', entity_id: { fields: ['settings_code'] } }
		},
		row: { fields: 'all' },
		// what a run paid each person
		payroll: {
			fields: ['payroll_run_id', 'employee_id', 'employment_id', 'breakdown'],
			payroll_run_id: { fields: ['kind', 'period', 'state'] }
		},
		// the salary listing and the overtime report, each payslip with its stint
		report: {
			fields: [
				'payroll_run_id',
				'employee_id',
				'gross_earnings',
				'net_pay',
				'tax_withheld',
				'employee_statutory',
				'employer_cost',
				'breakdown'
			],
			employment_id: {
				fields: ['employee_number', 'service_started_on'],
				employee_id: { fields: ['name', 'identity_number'] },
				terms: { fields: ['effective_from', 'clears', 'job_title', 'department'] }
			}
		},
		// what a law's rules read, found by its run
		facts: {
			fields: 'all',
			payroll_run_id: { fields: ['entity_id', 'period', 'pay_date', 'state'] }
		},
		// what a payslip paid, with its run and the law it was paid under
		paid: {
			fields: ['employee_id', 'gross_earnings', 'net_pay', 'breakdown'],
			payroll_run_id: {
				fields: ['kind', 'state', 'pay_date', 'salary_coverage'],
				entity_id: { fields: ['settings_code'] }
			}
		}
	}
});
