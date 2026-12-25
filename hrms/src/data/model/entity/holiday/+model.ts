import { applyRegisteredEffects } from '../../jurisdiction/service/registrations.js';
import { model } from '@norbital-ai/fuselage';
import { HOLIDAY_KINDS } from '../service/holiday_kind.js';

/** A holiday's fields a writer sets. */
const columns = [
	'date',
	'name',
	'kind',
	'published_at',
	'replaces',
	'given_to',
	'entity_id',
	'employee_id'
] as const;

export default model('holiday', {
	description: 'models.holiday.description',
	icon: 'lucide:calendar-x',
	record_label: "record.name + ' · ' + string(record.date)",
	fields: {
		date: {
			kind: 'date'
		},
		name: {
			kind: 'text'
		},
		kind: {
			kind: 'enum',
			values: HOLIDAY_KINDS,
			default: 'PUBLIC_HOLIDAY'
		},
		// set by the calendar's Publish action, shown in its table, never typed
		published_at: {
			kind: 'instant',
			optional: true,
			hidden: true
		},
		replaces: {
			kind: 'date',
			optional: true
		},
		given_to: {
			kind: 'enum',
			values: ['EVERYONE', 'ONLY_IF_OFF_ON_REPLACED_DATE'],
			default: 'EVERYONE'
		},
		entity_id: { kind: 'ref', to: 'entity', inverse: 'holiday' },
		// a holiday is the company's day; with a person named it is that person's alone: the day they keep the holiday
		// when their shift put it on another date (a night guard whose holiday shift starts as the holiday ends)
		employee_id: { kind: 'ref', to: 'employee_profile', inverse: 'holiday', optional: true }
	},
	queries: {
		default: {
			fields: 'all',
			entity_id: { fields: ['settings_code'] },
			// the person a holiday is for alone shows by name
			employee_id: { fields: ['name'] }
		},
		row: { fields: 'all' },
		kiosk: {
			fields: [
				'entity_id',
				'employee_id',
				'date',
				'name',
				'kind',
				'published_at',
				'replaces',
				'given_to'
			]
		},
		payroll: {
			fields: ['employee_id', 'date', 'name', 'kind', 'published_at', 'replaces', 'given_to'],
			entity_id: { fields: ['settings_code'] }
		}
	},
	create: {
		fields: columns,
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'holiday', changes);
		}
	},
	update: {
		fields: columns,
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'holiday', changes);
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'delete', 'holiday', changes);
		}
	}
});
