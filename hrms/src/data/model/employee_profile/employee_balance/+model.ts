import { model } from '@norbital-ai/fuselage';
import { writesLedger } from './service/entitlement_sync.js';
import { syncSoon } from './service/ledger_store.js';

export default model('employee_balance', {
	description: 'models.employee_balance.description',
	record_label: "has(record.employee_id.name) ? record.employee_id.name : 'Balance'",
	fields: {
		employee_id: { kind: 'ref', to: 'employee_profile' },
		/**
		 * The day the person's leave is counted from here: the leave year holding it is worked out whole, and one that ended
		 * before it leaves only what was recorded in it. The first sync sets it; HR moves it.
		 */
		kept_from: { kind: 'date', optional: true },
		account: {
			kind: 'json',
			shape: { kind: 'record', of: { kind: 'record', of: { kind: 'json' } } },
			default: {}
		}
	},
	constraints: { one_balance: { unique: ['employee_id'] } },
	// a company's balances are found through the person and their stints
	queries: {
		default: {
			fields: 'all',
			employee_id: { fields: ['name'], employment: { fields: ['entity_id'] } }
		},
		row: { fields: 'all' },
		payroll: { fields: ['employee_id', 'kept_from'] }
	},
	create: {
		fields: ['employee_id', 'kept_from', 'account'],
		transform: function* (changes, ctx) {
			if (!writesLedger(ctx)) return yield* ctx.refuse('errors.employee_balance_ledger_only');
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: ['kept_from', 'account'],
		transform: function* (changes, ctx) {
			if (!writesLedger(ctx) && changes.some((change) => change.changed('account')))
				return yield* ctx.refuse('errors.employee_balance_ledger_only');
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			// what carried since moves with it: the person's entitlements sync again
			yield* syncSoon(
				ctx,
				changes
					.filter((change) => change.before.kept_from != null && change.changed('kept_from'))
					.map(({ after }) => after.employee_id)
			);
		}
	}
});
