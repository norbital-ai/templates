import { model, type Id } from '@norbital-ai/fuselage';
import { RUN_STINT } from '../../../../lib/run_output.js';
import { Effect } from 'effect';
import { amendmentsFor, refusing } from '../../payroll_run/service/amendments.js';
import { assertFactsHold } from '../employee_balance/service/service.js';
import { ledgerKey } from '../employee_balance/service/core.js';
import {
	PARAMETER_FIELDS,
	PROFILE_FIELDS,
	STINT_FIELDS,
	TERM_FIELDS,
	employmentOn,
	partsIn,
	segmentsOf
} from '../service/person.js';
import { jsonObject, stableJson, type JsonObject } from '../../../../lib/foundation.js';
import { idOf, idsOf, queryRows, type Reader } from '../../../../lib/reads.js';

/** What a formula or a leave row reads of a dependant; the name is for people. */
const READ = [
	'relation',
	'born_on',
	'expected_on',
	'has_income',
	'disabled',
	'studying',
	'allocations'
] as const;
const DATED = ['id', 'employment_id', 'effective_from', 'clears'] as const;

/**
 * The paid periods a write to dependants reaches: each person's, from the dependant's own date (its birth or expected
 * date, the earlier of old and new), or every one where it has none. A change to the name alone reaches nothing.
 */
const touched = (
	changes: readonly { readonly before?: JsonObject; readonly after?: JsonObject }[]
) =>
	changes.flatMap(({ before, after }) => {
		const facts = (row: JsonObject | undefined) =>
			row === undefined ? null : stableJson(READ.map((field) => row[field] ?? null));
		const row = after ?? before;
		if (row === undefined || facts(before) === facts(after)) return [];
		const days = [before, after].map((held) =>
			held === undefined ? undefined : (held.born_on ?? held.expected_on ?? '1900-01-01')
		);
		return [
			{
				employee: String(row.employee_id),
				from: String(days.filter((day) => day !== undefined).toSorted()[0]),
				to: null
			}
		];
	});

/** A dependant taken away or moved must not leave days taken under it with nothing behind them. */
const factsHold = Effect.fnUntraced(function* (read: Reader, people: readonly unknown[]) {
	const ids = idsOf('employee_profile', people);
	const theirs = { employment_id: { is: { employee_id: { in: ids } } } };
	const got = yield* queryRows(read, {
		employment: { where: { employee_id: { in: ids } }, fields: [...STINT_FIELDS], limit: 10000 },
		contract_terms: {
			where: theirs,
			fields: [...DATED, 'signed_on', ...TERM_FIELDS],
			limit: 10000
		},
		statutory_parameters: {
			where: theirs,
			fields: [...DATED, ...PARAMETER_FIELDS],
			limit: 10000
		},
		employee_profile: { where: { id: { in: ids } }, fields: [...PROFILE_FIELDS], limit: 10000 },
		// the dependants as this write leaves them
		dependant: { where: { employee_id: { in: ids } }, limit: 10000, as_of: 'act' }
	});
	yield* assertFactsHold(
		read,
		partsIn(got).flatMap((parts) => {
			const on = segmentsOf(parts).at(-1)?.from;
			return on === undefined || parts.terms.length === 0
				? []
				: [{ employment: employmentOn(parts, on), on }];
		})
	);
});

/** A birth that has not happened yet is an expected date, never a date of birth. */
const bornAhead = (
	changes: readonly { readonly after: { readonly born_on?: string | null } }[],
	today: string
) => changes.some(({ after }) => after.born_on != null && String(after.born_on) > today);

export default model('dependant', {
	description:
		'One member of a person’s family, dated by its own birth or expected date. Every count or flag a scheme reads (dependants, a spouse’s income, births) is worked out from these rows, and a child’s birth is a leave event.',
	icon: 'lucide:users',
	record_label: 'has(record.name) ? record.name : string(record.relation)',
	fields: {
		employee_id: {
			kind: 'ref',
			to: 'employee_profile',
			inverse: 'dependants',
			on_delete: 'cascade'
		},
		relation: { kind: 'enum', values: ['CHILD', 'SPOUSE', 'PARENT'] },
		name: { kind: 'text', optional: true },
		born_on: { kind: 'date', optional: true },
		expected_on: { kind: 'date', optional: true },
		has_income: { kind: 'bool', optional: true },
		disabled: { kind: 'bool', optional: true },
		studying: { kind: 'bool', optional: true },
		/** HR's approved leave days for this child, keyed by leave code. */
		allocations: {
			kind: 'json',
			optional: true,
			shape: { kind: 'record', of: { kind: 'number', min: 0 } }
		}
	},
	outputs: {
		// the payroll run's named read: this model through the stint a run finds it by
		run: { fields: 'all', employee_id: { fields: ['id'], employment: RUN_STINT } },
		default: {
			fields: 'all',
			// a read reaches a person's dependants through the person and their stints
			employee_id: { fields: 'all', employment: { fields: 'all' } }
		}
	},
	// a dependant is a pay input and a leave fact: its write carries the amendment rows of the paid periods it reaches
	create: {
		fields: ['employee_id', 'name', ...READ],
		transform: function* (changes, ctx) {
			if (bornAhead(changes, ctx.today))
				return yield* ctx.refuse('errors.dependant_born_ahead', { field: 'born_on' });
			return {
				sets: changes.map(({ set }) => set),
				on_approved: yield* amendmentsFor(
					ctx.query,
					touched(changes.map(({ after }) => ({ after: jsonObject(after) })))
				).pipe(refusing(ctx))
			};
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ after }) => after.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	},
	update: {
		fields: ['name', ...READ],
		transform: function* (changes, ctx) {
			if (bornAhead(changes, ctx.today))
				return yield* ctx.refuse('errors.dependant_born_ahead', { field: 'born_on' });
			return {
				sets: changes.map(({ set }) => set),
				// the facts still hold, beside the paid periods it reaches; a fact that no longer holds refuses first
				on_approved: yield* Effect.all(
					[
						factsHold(
							ctx.query,
							changes.map(({ before }) => before.employee_id)
						),
						Effect.exit(
							amendmentsFor(
								ctx.query,
								touched(
									changes.map(({ before, after }) => ({
										before: jsonObject(before),
										after: jsonObject(after)
									}))
								)
							)
						)
					],
					{ concurrency: 'unbounded' }
				).pipe(
					Effect.flatMap(([, carried]) => carried),
					refusing(ctx)
				)
			};
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ after }) => after.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			return {
				on_approved: yield* Effect.all(
					[
						factsHold(
							ctx.query,
							changes.map(({ before }) => before.employee_id)
						),
						Effect.exit(
							amendmentsFor(
								ctx.query,
								touched(changes.map(({ before }) => ({ before: jsonObject(before) })))
							)
						)
					],
					{ concurrency: 'unbounded' }
				).pipe(
					Effect.flatMap(([, carried]) => carried),
					refusing(ctx)
				)
			};
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ before }) => before.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	}
});
