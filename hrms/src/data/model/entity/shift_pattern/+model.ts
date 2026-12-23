import { model } from '@norbital-ai/fuselage';
import { applyRegisteredEffects } from '../../jurisdiction/service/registrations.js';
import { closedUnder } from '../../payroll_run/service/refusals.js';

const onePatternShape = (pattern: unknown) => {
	if (typeof pattern !== 'object' || pattern === null) return false;
	const days = 'days' in pattern && pattern.days != null;
	const cycle = 'cycle' in pattern && Array.isArray(pattern.cycle);
	return (days ? 1 : 0) + (cycle ? 1 : 0) === 1;
};

const columns = ['entity_id', 'code', 'name', 'effective_range', 'pattern'] as const;
const shift = { kind: 'ref', to: 'shift_definition' } as const;

export default model('shift_pattern', {
	description: 'models.shift_pattern.description',
	record_label: 'record.code',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'shift_pattern' },
		code: { kind: 'text' },
		name: { kind: 'text', optional: true },
		effective_range: { kind: 'period', of: 'date', optional: true },
		pattern: {
			kind: 'object',
			fields: {
				week_start: {
					kind: 'enum',
					values: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'],
					default: 'MONDAY'
				},
				days: {
					kind: 'object',
					optional: true,
					fields: {
						MONDAY: shift,
						TUESDAY: shift,
						WEDNESDAY: shift,
						THURSDAY: shift,
						FRIDAY: shift,
						SATURDAY: shift,
						SUNDAY: shift
					}
				},
				cycle: {
					kind: 'object',
					many: true,
					optional: true,
					fields: { shift_definition_id: shift }
				}
			}
		}
	},
	constraints: { entity_code: { unique: ['entity_id', 'code'] } },
	outputs: {
		default: { fields: 'all', entity_id: { fields: ['settings_code'] } },
		kiosk: { fields: ['entity_id', 'code', 'name', 'effective_range', 'pattern'] }
	},
	create: {
		fields: columns,
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ after }) => !onePatternShape(after.pattern));
			if (row >= 0)
				return yield* ctx.refuse('errors.shift_pattern_one_shape', { row, field: 'pattern' });
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'shift_pattern', changes);
		}
	},
	update: {
		fields: columns,
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ after }) => !onePatternShape(after.pattern));
			if (row >= 0)
				return yield* ctx.refuse('errors.shift_pattern_one_shape', { row, field: 'pattern' });
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'shift_pattern', changes);
		}
	},
	delete: {
		// a pattern closed months followed is not deleted
		transform: function* (changes, ctx) {
			if (
				yield* closedUnder(ctx.query, {
					entity_id: { in: changes.map(({ before }) => before.entity_id) }
				})
			)
				return yield* ctx.refuse('errors.shift_pattern_paid');
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'delete', 'shift_pattern', changes);
		}
	}
});
