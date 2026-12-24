import { model, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { refusing } from '../../payroll_run/service/refusals.js';
import { assertFactsHold } from '../employee_balance/service/service.js';
import { ledgerKey } from '../employee_balance/service/core.js';
import {
	PARAMETER_FIELDS,
	PROFILE_FIELDS,
	STINT_FIELDS,
	FAMILY,
	TERM_FIELDS,
	employmentOn,
	memberFrom,
	partsIn,
	segmentsOf
} from '../service/person.js';
import { ALWAYS } from '../../../../lib/dated.js';
import { idsOf, queryRows, type Reader } from '../../../../lib/reads.js';

const DATED = ['id', 'employment_id', 'effective_from', 'clears'] as const;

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
	description: 'models.dependant.description',
	icon: 'lucide:users',
	record_label: 'has(record.name) ? record.name : string(record.relation)',
	fields: {
		employee_id: {
			kind: 'ref',
			to: 'employee_profile',
			inverse: 'dependants',
			on_delete: 'cascade'
		},
		/** The days the row is true: a changed income or disability ends it and adds one from that day. */
		effective_range: { kind: 'period', of: 'date' },
		relation: { kind: 'enum', values: ['CHILD', 'SPOUSE', 'PARENT'] },
		name: { kind: 'text', optional: true },
		born_on: { kind: 'date', optional: true },
		expected_on: { kind: 'date', optional: true },
		has_income: { kind: 'bool', optional: true },
		disabled: { kind: 'bool', optional: true }
	},
	outputs: {
		default: {
			fields: 'all',
			// a read reaches a person's dependants through the person and their stints
			employee_id: { fields: 'all', employment: { fields: 'all' } }
		}
	},
	create: {
		fields: ['employee_id', 'effective_range', 'name', ...FAMILY],
		filled: { fields: ['effective_range'] },
		transform: function* (changes, ctx) {
			if (bornAhead(changes, ctx.today))
				return yield* ctx.refuse('errors.dependant_born_ahead', { field: 'born_on' });
			const { employee_profile } = yield* ctx.query({
				employee_profile: {
					where: { id: { in: [...new Set(changes.map(({ set }) => set.employee_id))] } },
					fields: ['true_as_of'],
					limit: 10000
				}
			});
			const since = new Map(employee_profile.rows.map((row) => [row.id, row.true_as_of]));
			return changes.map(({ set }) => ({
				...set,
				effective_range: set.effective_range ?? {
					from: PlainDate.unsafe(memberFrom(set, since.get(set.employee_id) ?? ALWAYS, ctx.today)),
					to: null
				}
			}));
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ after }) => after.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	},
	update: {
		fields: ['effective_range', 'name', ...FAMILY],
		transform: function* (changes, ctx) {
			if (bornAhead(changes, ctx.today))
				return yield* ctx.refuse('errors.dependant_born_ahead', { field: 'born_on' });
			yield* factsHold(
				ctx.query,
				changes.map(({ before }) => before.employee_id)
			).pipe(refusing(ctx));
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ after }) => after.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* factsHold(
				ctx.query,
				changes.map(({ before }) => before.employee_id)
			).pipe(refusing(ctx));
		},
		effect: function* (changes, ctx) {
			const employees = [...new Set(changes.map(({ before }) => before.employee_id))];
			yield* ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
		}
	}
});
