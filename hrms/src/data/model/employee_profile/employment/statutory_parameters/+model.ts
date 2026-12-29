import { model, type Id, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { inForce } from '../../../../../service/dated/+service.js';
import type { JsonObject } from '../../../../../service/foundation/+service.js';
import { idsOf, queryRows } from '../../../../../service/reads/io.js';
import { declaredWrite } from '../../../jurisdiction/service/configuration.js';
import { refusing } from '../../../payroll_run/service/refusals.js';
import { PARAMETER_FIELDS, parametersChange } from '../../service/person.js';
import { afterDated, datedWrite } from '../+model.js';

type Told = {
	readonly id?: string | undefined;
	readonly employment_id: Id<'employment'>;
	readonly effective_from: string;
	readonly parameters?: JsonObject | null | undefined;
};
/**
 * What these rows tell the law of a person is what the law of each stint's company declares on the row's date
 * (`declaredWrite`). A value stands where the law was already told it of the person on that day: by the row `before`
 * an update, or by the rows before it in any of their stints, so a transfer or a rehire carries what stood. A hire's
 * stint is read as its act leaves it.
 */
const declared = Effect.fnUntraced(function* (
	ctx: WriteCtx<'statutory_parameters'>,
	changes: readonly { readonly before?: Told; readonly after: Told }[]
) {
	const { employment } = yield* queryRows({
		employment: ctx.query.employment({
			name: 'kiosk',
			where: { id: { in: changes.map(({ after }) => after.employment_id) } },
			as_of: 'write',
			limit: 10000
		})
	});
	const stints = new Map(employment.map((row) => [String(row.id), row]));
	const got = yield* queryRows({
		entity: ctx.query.entity({ name: 'self_service', limit: 10000 }),
		statutory_parameters: ctx.query.statutory_parameters({
			name: 'payroll',
			where: {
				employment_id: {
					is: {
						employee_id: {
							in: idsOf(
								'employee_profile',
								employment.map((row) => row.employee_id)
							)
						}
					}
				}
			},
			limit: 10000
		})
	});
	const law = new Map(got.entity.map((row) => [String(row.id), row.settings_code]));
	yield* declaredWrite(
		ctx.query,
		'employee_statutory_parameters',
		changes.map(({ before, after }) => {
			const stint = stints.get(after.employment_id);
			const told = inForce(
				got.statutory_parameters
					.filter(
						(row) => row.id !== after.id && row.employment_id?.employee_id === stint?.employee_id
					)
					.map(parametersChange),
				after.effective_from
			).state;
			return {
				law: law.get(String(stint?.entity_id)),
				on: after.effective_from,
				values: after.parameters,
				before: { ...told, ...before?.parameters }
			};
		})
	).pipe(refusing(ctx));
});

export default model('statutory_parameters', {
	description: 'models.statutory_parameters.description',
	icon: 'lucide:landmark',
	record_label: 'record.effective_from',
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'parameters', on_delete: 'cascade' },
		effective_from: { kind: 'date' },
		/** What the law is told of the person: the values of the parameters its jurisdiction's employee statutory parameters declare. A row sets the parameters it names; the others stand. */
		parameters: {
			kind: 'json',
			shape: { kind: 'record', of: { kind: 'json' } },
			optional: true
		},
		/** The parameters taken away from this date, by name. */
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
		// a run finds a stint's rows by its person
		payroll: {
			fields: ['effective_from', 'clears', ...PARAMETER_FIELDS],
			employment_id: { fields: ['employee_id'] }
		},
		// what a law's rules and a year's return read, found by the stint's person or company
		facts: { fields: 'all', employment_id: { fields: ['employee_id', 'entity_id'] } }
	},
	// every write is checked on the stint it leaves, on its date and at every later change, and the values it writes
	// on what the law declares
	create: {
		fields: ['employment_id', 'effective_from', ...PARAMETER_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			yield* datedWrite(ctx, 'create', 'statutory_parameters', changes);
			yield* declared(
				ctx,
				changes.map(({ after }) => ({ after }))
			);
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'create', 'statutory_parameters', changes);
		}
	},
	update: {
		fields: ['effective_from', ...PARAMETER_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			yield* datedWrite(ctx, 'update', 'statutory_parameters', changes);
			yield* declared(ctx, changes);
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'update', 'statutory_parameters', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* datedWrite(ctx, 'delete', 'statutory_parameters', changes);
		},
		effect: function* (changes, ctx) {
			yield* afterDated(ctx, 'delete', 'statutory_parameters', changes);
		}
	}
});
