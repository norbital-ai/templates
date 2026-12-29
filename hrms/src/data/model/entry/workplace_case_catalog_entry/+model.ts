import { model, type WriteCtx } from '@norbital-ai/fuselage';
import {
	isJsonObject,
	jsonObject,
	type JsonObject
} from '../../../../service/foundation/+service.js';
import type { Reader } from '../../../../service/reads/io.js';
import { lawsFor } from '../../jurisdiction/service/registration_context.js';
import { Effect } from 'effect';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';
import { refusing } from '../../payroll_run/service/refusals.js';

/**
 * A case carries the inputs its catalogue row marks as required: one rule for every jurisdiction. The row is the one
 * its code names in the law in force the day the case opened.
 */
const missingInputs = Effect.fnUntraced(function* (
	read: Reader,
	verb: 'create' | 'update',
	entries: readonly JsonObject[]
) {
	const { laws } = yield* lawsFor(read, 'workplace_case_catalog_entry', verb, entries);
	const lawAt = new Map(laws.flatMap(({ law, at }) => at.map((index) => [index, law] as const)));
	for (const [index, entry] of entries.entries()) {
		const row = lawAt
			.get(index)
			?.rows.workplace_case_catalog.find((held) => held.code === entry.catalog_code);
		const schema = jsonObject(jsonObject(row?.lookup ?? {}).input_schema ?? {});
		const inputs = isJsonObject(entry.inputs) ? entry.inputs : {};
		const missing = (Array.isArray(schema.required) ? schema.required.map(String) : []).filter(
			(key) => inputs[key] == null || inputs[key] === ''
		);
		if (missing.length > 0) return { row: index, inputs: missing.join(', ') };
	}
	return undefined;
});

/** Nothing is missing, and every rule the law registers for a case holds. */
const complete = Effect.fnUntraced(function* (
	ctx: WriteCtx<'workplace_case_catalog_entry'>,
	verb: 'create' | 'update',
	rows: readonly JsonObject[]
) {
	const missing = yield* missingInputs(ctx.query, verb, rows);
	if (missing !== undefined)
		return yield* ctx.refuse('errors.workplace_case_missing_inputs', {
			row: missing.row,
			field: 'inputs',
			values: { inputs: missing.inputs }
		});
	yield* validateRegistered(ctx.query, 'workplace_case_catalog_entry', verb, rows).pipe(
		refusing(ctx)
	);
});

/** A case's fields a writer sets. */
const columns = [
	'catalog_code',
	'employment_id',
	'severity',
	'occurred_on',
	'location',
	'reference',
	'description',
	'opened_on',
	'scheduled_on',
	'closed_on',
	'inputs',
	'evidence_file'
] as const;

export default model('workplace_case_catalog_entry', {
	description: 'models.workplace_case_catalog_entry.description',
	record_label: "record.catalog_code + ' · ' + string(record.opened_on)",
	fields: {
		catalog_code: { kind: 'text' },
		employment_id: {
			kind: 'ref',
			to: 'employment',
			inverse: 'workplace_case_catalog_entry',
			on_delete: 'restrict'
		},
		severity: {
			kind: 'enum',
			values: [
				'DEATH',
				'PERMANENT_TOTAL_DISABILITY',
				'SERIOUS_INJURY',
				'MINOR_INJURY',
				'NEAR_MISS',
				'PROPERTY_DAMAGE',
				'N/A'
			],
			default: 'N/A'
		},
		occurred_on: { kind: 'date', optional: true },
		location: { kind: 'text', optional: true },
		reference: { kind: 'text', optional: true },
		description: { kind: 'text', optional: true },
		opened_on: { kind: 'date' },
		scheduled_on: { kind: 'date', optional: true },
		closed_on: { kind: 'date', optional: true },
		inputs: { kind: 'json', shape: { kind: 'record', of: { kind: 'json' } }, default: {} },
		evidence_file: {
			kind: 'file',
			accept: ['*/*'],
			max: '20MiB',
			optional: true
		}
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	queries: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } }
		},
		row: { fields: 'all' },
		// what a law's rules read, found by the stint's person or company
		facts: { fields: 'all', employment_id: { fields: ['employee_id', 'entity_id'] } }
	},
	create: {
		fields: columns,
		transform: function* (changes, ctx) {
			const rows = changes.map((c) => jsonObject(c.after));
			yield* complete(ctx, 'create', rows);
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'workplace_case_catalog_entry', changes);
		}
	},
	update: {
		fields: columns,
		transform: function* (changes, ctx) {
			yield* complete(
				ctx,
				'update',
				changes.map((change) => jsonObject(change.after))
			);
			return changes.map((change) => change.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'workplace_case_catalog_entry', changes);
		}
	}
	// no delete exposure, as before: the old `effect.deleted` could not run, and a delete effect would expose delete
});
