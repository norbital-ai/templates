import { model } from '@norbital-ai/fuselage';
import { TERM_FIELDS } from '../../service/person.js';
import { idOf } from '../../../../../service/reads/io.js';
import { afterDated, datedWrite } from '../+model.js';

const named = (clears: readonly string[] | null | undefined) =>
	(clears ?? []).every((name) => TERM_FIELDS.some((field) => field === name));

export default model('contract_terms', {
	description: 'models.contract_terms.description',
	icon: 'lucide:file-text',
	record_label: 'record.effective_from',
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'terms', on_delete: 'cascade' },
		effective_from: { kind: 'date' },
		/** A change signed after a period's pay date does not apply to that period; the signing month pays it back. */
		signed_on: { kind: 'date', optional: true },
		engagement: {
			kind: 'enum',
			optional: true,
			values: ['EMPLOYEE', 'PART_TIME', 'CONTRACTOR', 'INTERN', 'APPRENTICE', 'CONSULTANT', 'PAYEE']
		},
		// the payroll this person is paid in; a company with one group fills it in on a stint's first terms
		pay_group_id: {
			kind: 'ref',
			to: 'pay_group',
			inverse: 'contract_terms',
			optional: true,
			on_delete: 'restrict'
		},
		signed_contract_period: { kind: 'period', of: 'date', optional: true },
		probation_period: { kind: 'period', of: 'date', optional: true },
		/** The agreed rate: exactly one basis, and its amount. */
		rate: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'union',
				by: 'unit',
				arms: {
					MONTHLY: { amount: { kind: 'number', min: 0 } },
					DAILY: { amount: { kind: 'number', min: 0 } },
					HOURLY: { amount: { kind: 'number', min: 0 } }
				}
			}
		},
		normal_hours_per_day: { kind: 'json', shape: { kind: 'number', min: 0 }, optional: true },
		normal_hours_per_week: { kind: 'json', shape: { kind: 'number', min: 0 }, optional: true },
		normal_days_per_week: {
			kind: 'json',
			shape: { kind: 'number', min: 0, max: 7 },
			optional: true
		},
		employer_bears_income_tax: { kind: 'bool', optional: true },
		employee_borne_tax_items: { kind: 'text', many: true, optional: true },
		job_title: { kind: 'text', optional: true },
		department: { kind: 'text', optional: true },
		statutory_work_category: { kind: 'text', optional: true },
		work_classification: { kind: 'text', optional: true },
		work_region: { kind: 'text', optional: true },
		worksite: { kind: 'text', optional: true },
		shift_pattern_id: { kind: 'ref', to: 'shift_pattern', optional: true },
		notice_period: {
			kind: 'object',
			optional: true,
			fields: {
				value: { kind: 'number', min: 0 },
				unit: { kind: 'enum', values: ['DAYS', 'WEEKS', 'MONTHS'] }
			}
		},
		/** Exact unworked shift minutes are taken off pay; empty takes none. */
		dock_undertime: { kind: 'bool', optional: true },
		/** Service counts every stint under the law, rehires included; empty counts the current unbroken one alone. */
		cumulative_service: { kind: 'bool', optional: true },
		annual_leave_carry_limit_days: {
			kind: 'json',
			shape: { kind: 'number', min: 0 },
			optional: true
		},
		wage_payment_method: {
			kind: 'enum',
			values: ['BANK', 'CASH', 'CHEQUE', 'DIGITAL'],
			optional: true
		},
		allowances: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'record',
				of: { kind: 'object', fields: { amount: { kind: 'number', min: 0 } } }
			}
		},
		/** The terms above taken away from this date. */
		clears: { kind: 'text', many: true, optional: true }
	},
	constraints: { one_change: { unique: ['employment_id', 'effective_from'] } },
	queries: {
		default: {
			fields: 'all',
			// a read reaches a stint's rows through the stint, its person and its company
			employment_id: {
				fields: 'all',
				employee_id: { fields: 'all', employment: { fields: 'all' } },
				entity_id: { fields: 'all' }
			}
		},
		row: { fields: 'all' },
		kiosk: {
			fields: ['employment_id', 'effective_from', 'shift_pattern_id', 'clears']
		},
		// a run finds a stint's rows by its person
		payroll: {
			fields: ['effective_from', 'clears', 'signed_on', ...TERM_FIELDS],
			employment_id: { fields: ['employee_id'] }
		},
		// what a law's rules and a year's return read, found by the stint's person or company
		facts: { fields: 'all', employment_id: { fields: ['employee_id', 'entity_id'] } }
	},
	// every write is checked on the stint it leaves, on its date and at every later change
	create: {
		fields: ['employment_id', 'effective_from', 'signed_on', ...TERM_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			const unknown = changes.findIndex(({ after }) => !named(after.clears));
			if (unknown >= 0)
				return yield* ctx.refuse('errors.contract_terms_clears', { row: unknown, field: 'clears' });
			const filled = yield* datedWrite(ctx, 'create', 'contract_terms', changes);
			return changes.map(({ set, after }) => {
				const group = filled.get(after.id);
				return group === undefined ? set : { ...set, pay_group_id: idOf('pay_group', group) };
			});
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'create', 'contract_terms', changes);
		}
	},
	update: {
		fields: ['effective_from', 'signed_on', ...TERM_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			const unknown = changes.findIndex(({ after }) => !named(after.clears));
			if (unknown >= 0)
				return yield* ctx.refuse('errors.contract_terms_clears', { row: unknown, field: 'clears' });
			yield* datedWrite(ctx, 'update', 'contract_terms', changes);
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'update', 'contract_terms', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* datedWrite(ctx, 'delete', 'contract_terms', changes);
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'delete', 'contract_terms', changes);
		}
	}
});
