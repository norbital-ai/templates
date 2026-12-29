import { model } from '@norbital-ai/fuselage';
import { normalizeSkill } from '../../../service/matching/+service.ts';

/** Bookable service catalog: runtime skill tag, category, duration, and price. */
export default model('services', {
	description: 'models.services.description',
	icon: 'lucide:briefcase',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text', max: 160 },
		category: { kind: 'text', max: 80, optional: true },
		skill: { kind: 'text', max: 80 },
		duration_minutes: { kind: 'int', min: 15, max: 720 },
		price: { kind: 'money' },
		description: { kind: 'text', max: 1000, optional: true },
		active: { kind: 'bool', default: true }
	},
	constraints: { name: { unique: ['name'] } },
	indexes: { find: { text: ['name', 'category', 'skill'] } },
	queries: {
		default: 'all',
		customer: { fields: { exclude: ['active'] } },
		portal: { fields: { exclude: ['skill', 'active'] } },
		provider: { fields: ['name', 'category', 'duration_minutes', 'description'] },
		/** What a start time is found by. */
		matching: { fields: ['skill', 'duration_minutes', 'active'] }
	},
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const out = [];
			for (const [row, { set }] of changes.entries()) {
				const skill = normalizeSkill(set.skill);
				if (skill === '')
					return yield* ctx.refuse('errors.skill_required', { row, field: 'skill' });
				out.push({ ...set, skill });
			}
			return out;
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const out = [];
			for (const [row, { set }] of changes.entries()) {
				if (set.skill === undefined) {
					out.push(set);
					continue;
				}
				const skill = normalizeSkill(set.skill);
				if (skill === '')
					return yield* ctx.refuse('errors.skill_required', { row, field: 'skill' });
				out.push({ ...set, skill });
			}
			return out;
		}
	},
	delete: {}
});
