import { model } from '@norbital-ai/fuselage';
import { applyRegisteredEffects } from '../../../jurisdiction/service/registrations.js';

const columns = ['entity_id', 'code', 'name', 'effective_range', 'variant'] as const;
export default model('shift_definition', {
	description: 'models.shift_definition.description',
	record_label: 'record.code',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'shift_definition' },
		code: { kind: 'text' },
		name: { kind: 'text', optional: true },
		effective_range: { kind: 'period', of: 'date' },
		variant: {
			kind: 'object',
			fields: {
				day_type: { kind: 'enum', values: ['WORK', 'REST', 'OFF', 'ABS'] },
				start_time: { kind: 'time', optional: true },
				end_time: { kind: 'time', optional: true },
				ends_next_day: { kind: 'bool' },
				breaks: {
					kind: 'object',
					many: true,
					fields: {
						start_time: { kind: 'time' },
						end_time: { kind: 'time' },
						paid: { kind: 'bool' }
					}
				},
				untimed_hours: { kind: 'number', min: 0, optional: true }
			}
		}
	},
	constraints: { entity_code: { unique: ['entity_id', 'code'] } },
	queries: {
		default: { fields: 'all', entity_id: { fields: ['settings_code'] } },
		row: { fields: 'all' },
		kiosk: { fields: ['entity_id', 'code', 'name', 'effective_range', 'variant'] },
		payroll: {
			fields: ['code', 'effective_range', 'variant'],
			entity_id: { fields: ['settings_code'] }
		}
	},
	create: {
		fields: columns,
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'shift_definition', changes);
		}
	},
	update: {
		fields: columns,
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'shift_definition', changes);
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'delete', 'shift_definition', changes);
		}
	}
});
