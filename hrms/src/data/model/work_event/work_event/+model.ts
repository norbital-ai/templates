import { jsonObject } from '../../../../service/foundation/+service.js';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';
import { refusing } from '../../payroll_run/service/refusals.js';
import { model, type WriteCtx } from '@norbital-ai/fuselage';

/** An event names a row its company's law holds, and answers that law's registered rules. */
const placed = (
	ctx: WriteCtx<'work_event'>,
	operation: 'create' | 'update',
	changes: readonly { readonly after: object }[]
) =>
	validateRegistered(
		ctx.query,
		'work_event',
		operation,
		changes.map(({ after }) => jsonObject(after))
	).pipe(refusing(ctx));

export default model('work_event', {
	description: 'models.work_event.description',
	record_label: 'record.description',
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', optional: true },
		catalog_code: { kind: 'text' },
		from: { kind: 'date' },
		to: { kind: 'date', optional: true },
		location: { kind: 'text', optional: true },
		description: { kind: 'text', optional: true },
		evidence_file: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		}
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	queries: {
		default: {
			fields: 'all',
			entity_id: { fields: 'all' },
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } }
		},
		payroll: {
			fields: ['employment_id', 'catalog_code', 'from', 'to', 'location'],
			entity_id: { fields: ['settings_code'] }
		}
	},
	create: {
		fields: [
			'entity_id',
			'employment_id',
			'catalog_code',
			'from',
			'to',
			'location',
			'description',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			yield* placed(ctx, 'create', changes);
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'work_event', changes);
		}
	},
	update: {
		fields: [
			'employment_id',
			'catalog_code',
			'from',
			'to',
			'location',
			'description',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			yield* placed(ctx, 'update', changes);
			return changes.map((change) => change.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'work_event', changes);
			if (
				changes.some(({ before, after }) => before.from <= ctx.today || after.from <= ctx.today)
			) {
				yield* ctx.schedule('ledger', {}, { key: 'ledger' });
			}
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'delete', 'work_event', changes);
			if (changes.some(({ before }) => before.from <= ctx.today)) {
				yield* ctx.schedule('ledger', {}, { key: 'ledger' });
			}
		}
	}
});
