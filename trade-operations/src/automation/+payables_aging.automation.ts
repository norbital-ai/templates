import { automation } from '@norbital-ai/fuselage';
import { readPayablesAgingAt } from '../lib/reports.js';

const agingBaseFields = {
	order: { kind: 'ref', to: 'orders', optional: true },
	order_number: { kind: 'text' },
	party: { kind: 'text' },
	party_name: { kind: 'text' },
	ledger: { kind: 'ref', to: 'sys_integration' },
	ledger_name: { kind: 'text' },
	contact_id: { kind: 'text', optional: true },
	reference: { kind: 'text' },
	currency: { kind: 'currency' },
	as_of: { kind: 'date' },
	balance: { kind: 'text' },
	overpaid: { kind: 'text' },
	credit: { kind: 'text' },
	unapplied: { kind: 'text' }
} as const;

const payableRowShape = {
	kind: 'union',
	by: 'kind',
	arms: {
		open_item: {
			...agingBaseFields,
			invoice: { kind: 'ref', to: 'transactions', optional: true },
			issued_on: { kind: 'date', optional: true },
			due_on: { kind: 'date', optional: true },
			kingdee_due_on: { kind: 'date', optional: true },
			settlement: { kind: 'text', optional: true },
			delivered_on: { kind: 'date', optional: true },
			linked_contact_id: { kind: 'text', optional: true },
			standalone: { kind: 'bool', optional: true },
			offsets: {
				kind: 'object',
				fields: {
					target_contact_id: { kind: 'text' },
					amount: { kind: 'text' }
				},
				optional: true,
				many: true
			},
			bucket: { kind: 'enum', values: ['not_due', '1_30', '31_60', '61_90', 'over_90', 'undated'] },
			entry_kind: { kind: 'enum', values: ['invoice', 'expense'], optional: true }
		},
		unapplied: {
			...agingBaseFields,
			settled_on: { kind: 'date' },
			bucket: { kind: 'enum', values: ['unapplied'] },
			entry_kind: { kind: 'enum', values: ['payment'], optional: true }
		}
	}
} as const;

/**
 * Computes account-wide payables aging on the server (rolling back `source_payables` shards and
 * enriching invoice/PO links beside Postgres) so the browser gets the result in one round trip.
 */
export default automation({
	description: 'automations.payables_aging.description',
	mode: 'call',
	input: {
		as_of: { kind: 'date' }
	},
	output: {
		kind: 'object',
		fields: {
			heads: {
				kind: 'object',
				many: true,
				fields: {
					source: {
						kind: 'object',
						optional: true,
						fields: {
							id: { kind: 'ref', to: 'sys_integration' },
							name: { kind: 'text' }
						}
					},
					shard: { kind: 'int' },
					currency: { kind: 'currency' },
					observed_at: { kind: 'instant' }
				}
			},
			accruals: {
				kind: 'object',
				many: true,
				fields: {
					ledger: { kind: 'ref', to: 'sys_integration' },
					ledger_name: { kind: 'text' },
					currency: { kind: 'currency' },
					period: { kind: 'text' },
					amount: { kind: 'text' }
				}
			},
			rows: { ...payableRowShape, many: true, optional: true },
			related_keys: { kind: 'text', many: true }
		}
	},
	policies: ['manager'],
	run: function* (input, ctx) {
		const aging = yield* readPayablesAgingAt(ctx, input.as_of, true, {
			transactions: true,
			integrations: true,
			purchases: true,
			parties: true
		});
		if (aging.incomplete) return yield* ctx.refuse('errors.aging_incomplete');
		return {
			heads: aging.heads.map((head) => ({
				source: head.source ? { id: head.source.id, name: head.source.name } : null,
				shard: head.shard,
				currency: head.currency,
				observed_at: head.observed_at
			})),
			accruals: aging.accruals,
			rows: aging.rows,
			related_keys: [...aging.relatedKeys]
		};
	}
});
