import { model } from '@norbital-ai/fuselage';
import { refusing } from '../../payroll_run/service/refusals.js';
import { lawWrite } from '../service/configuration.js';

export default model('jurisdiction_change', {
	description: 'models.jurisdiction_change.description',
	icon: 'lucide:calendar-plus',
	record_label: 'record.effective_from',
	fields: {
		jurisdiction_code: { kind: 'text' },
		effective_from: { kind: 'date' },
		/** The research finding that wrote it: in force only while that finding is confirmed. */
		finding_id: {
			kind: 'ref',
			to: 'statutory_finding',
			optional: true,
			inverse: 'law_changes',
			on_delete: 'cascade'
		},
		/** Keyed by family, then by row code, then by field. */
		law: { kind: 'json', shape: { kind: 'record', of: { kind: 'json' } } }
	},
	queries: {
		default: { fields: 'all', finding_id: { fields: ['status'] } },
		row: { fields: 'all' }
	},
	// every write is checked on the law its act leaves, on its date and at every later change
	create: {
		fields: ['jurisdiction_code', 'effective_from', 'finding_id', 'law'],
		transform: function* (changes, ctx) {
			yield* lawWrite(
				ctx.query,
				changes.map(({ after }) => after.jurisdiction_code)
			).pipe(refusing(ctx));
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: ['effective_from', 'law'],
		transform: function* (changes, ctx) {
			yield* lawWrite(
				ctx.query,
				changes.map(({ before }) => before.jurisdiction_code)
			).pipe(refusing(ctx));
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			if (
				changes.some(
					({ before, after }) =>
						before.effective_from <= ctx.today || after.effective_from <= ctx.today
				)
			) {
				yield* ctx.schedule('ledger', {}, { key: 'ledger' });
			}
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* lawWrite(
				ctx.query,
				changes.map(({ before }) => before.jurisdiction_code)
			).pipe(refusing(ctx));
		},
		effect: function* (changes, ctx) {
			if (changes.some(({ before }) => before.effective_from <= ctx.today)) {
				yield* ctx.schedule('ledger', {}, { key: 'ledger' });
			}
		}
	}
});
