import { Effect } from 'effect';
import { model, type WriteCtx } from '@norbital-ai/fuselage';

const KINGDEE_ID = /^[1-9]\d{0,9}$/;
const MAX_SQL_INT = 2147483647;
const kingdeeIdFields = [
	'kingdee_employee_id',
	'kingdee_department_id',
	'kingdee_biller_id'
] as const;

type KingdeeIdSet = Partial<Record<(typeof kingdeeIdFields)[number], string | null | undefined>>;

const normalizeProfileSets = Effect.fnUntraced(function* <T extends KingdeeIdSet>(
	changes: readonly { readonly set: T }[],
	ctx: WriteCtx<'user_profiles'>
) {
	const sets: T[] = [];
	for (const [i, { set }] of changes.entries()) {
		let next: T = { ...set };
		for (const field of kingdeeIdFields) {
			const value = next[field];
			if (value === undefined) continue;
			// a blank id is none; Kingdee keeps ids as positive SQL ints
			const normalized = value?.trim() || null;
			if (
				normalized !== null &&
				!(KINGDEE_ID.test(normalized) && Number(normalized) <= MAX_SQL_INT)
			)
				return yield* ctx.refuse('errors.kingdee_id_invalid', { row: i, field });
			next = { ...next, [field]: normalized };
		}
		sets.push(next);
	}
	return sets;
});

/** A member's Kingdee employee, department and maker of documents, and the brands they handle. */
export default model('user_profiles', {
	description: 'models.user_profiles.description',
	icon: 'lucide:id-card',
	record_label: 'record.user_id.name',
	fields: {
		user_id: { kind: 'ref', to: 'sys_user' },
		kingdee_employee_id: { kind: 'text', optional: true },
		kingdee_department_id: { kind: 'text', optional: true },
		kingdee_biller_id: { kind: 'text', optional: true },
		notes: { kind: 'text', optional: true }
	},
	constraints: { user: { unique: ['user_id'] } },
	indexes: { search: { text: ['kingdee_employee_id'] } },
	// a profile shows its member by name in its own read
	queries: {
		default: {
			fields: 'all',
			user_id: { fields: ['name'] },
			brands: { fields: ['brand'], brand: { fields: ['name'] } }
		},
		row: { fields: 'all' },
		// who a Kingdee employee is here, and whether they still sign in: an invoice names its salesperson by it
		employees: { fields: ['user_id', 'kingdee_employee_id'], user_id: { fields: ['active'] } }
	},
	create: {
		fields: 'all',
		brands: { fields: ['brand'] },
		transform: function* (changes, ctx) {
			return yield* normalizeProfileSets(changes, ctx);
		}
	},
	update: {
		fields: { exclude: ['user_id'] },
		brands: { fields: ['brand'] },
		transform: function* (changes, ctx) {
			return yield* normalizeProfileSets(changes, ctx);
		}
	},
	delete: {}
});
