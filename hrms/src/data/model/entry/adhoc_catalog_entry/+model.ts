import { model } from '@norbital-ai/fuselage';
import { amendmentsFor } from '../../payroll_run/service/amendments.js';
import { entryCreate, entryDelete, entryUpdate } from '../service/entries.js';
import { tap } from '../../jurisdiction/service/registrations.js';
import { refusing } from '../../payroll_run/service/amendments.js';
import { jsonObject } from '../../../../lib/foundation.js';
import { capBreach } from '../service/deduction_cap.js';
import { adhocDeducts } from '../../../../lib/deduction_cap.js';
import type { WriteCtx } from '@norbital-ai/fuselage';

/** No ad hoc deduction takes its month past the jurisdiction's deduction cap (`capBreach`): `replaced` are the rows it edits. */
const assertWithinCap = function* (
	ctx: WriteCtx<'adhoc_catalog_entry'>,
	rows: readonly {
		readonly employment_id: string;
		readonly catalog_code: string;
		readonly quantity: string;
		readonly unit?: string | undefined;
		readonly incurred_on: string;
	}[],
	replaced: readonly string[]
) {
	const breach = yield* capBreach(
		ctx.query,
		'adhoc_catalog_entry',
		rows.map((row) => jsonObject(row)),
		replaced,
		(index, law) => {
			const row = rows[index];
			return row === undefined || !adhocDeducts(law, row.catalog_code, row.unit)
				? undefined
				: {
						employment_id: row.employment_id,
						on: row.incurred_on,
						code: row.catalog_code,
						amount: row.quantity
					};
		}
	).pipe(refusing(ctx));
	if (breach !== undefined)
		return yield* ctx.refuse('errors.deduction_cap_exceeded', {
			row: breach.index,
			field: 'quantity',
			values: breach.values
		});
};

export default model('adhoc_catalog_entry', {
	description: 'One ad-hoc payment or deduction for an employment.',
	record_label:
		"record.employment_id.employee_number + ' · ' + record.catalog_code + ' · ' + string(record.quantity)",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'adhoc_catalog_entry' },
		catalog_code: { kind: 'text' },
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'adhoc',
			optional: true,
			on_delete: 'set_null'
		},
		description: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 12, min: 0 },
		unit: {
			kind: 'enum',
			values: ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'],
			default: 'MONEY'
		},
		incurred_on: { kind: 'date' },
		evidence_file: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		}
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	outputs: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' }
		}
	},
	create: {
		fields: [
			'entity_id',
			'employment_id',
			'catalog_code',
			'description',
			'quantity',
			'unit',
			'incurred_on',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			yield* assertWithinCap(
				ctx,
				changes.map((change) => change.after),
				[]
			);
			return yield* entryCreate(ctx, 'adhoc_catalog_entry', changes, (touched) =>
				amendmentsFor(ctx.query, touched)
			);
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'adhoc_catalog_entry',
				changes.map(({ after }) => ({ after }))
			);
		}
	},
	update: {
		fields: [
			'payroll_run_id',
			'catalog_code',
			'description',
			'quantity',
			'unit',
			'incurred_on',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			yield* assertWithinCap(
				ctx,
				changes.map((change) => change.after),
				changes.map((change) => String(change.before.id))
			);
			return yield* entryUpdate(ctx, 'adhoc_catalog_entry', changes, (touched) =>
				amendmentsFor(ctx.query, touched)
			);
		},
		effect: function* (changes, ctx) {
			yield* tap(ctx, 'update', 'adhoc_catalog_entry', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			return yield* entryDelete(ctx, 'adhoc_catalog_entry', changes, (touched) =>
				amendmentsFor(ctx.query, touched)
			);
		}
	}
});
