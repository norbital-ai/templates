import { Effect } from 'effect';
import { applyRegisteredEffects } from '../jurisdiction/service/registrations.js';
import { model } from '@norbital-ai/fuselage';
import { ALWAYS } from '../../../service/dated/+service.js';
import { LATE_NOTICE_POLICIES } from './service/company.js';

/** The company's fields a writer sets. */
const columns = [
	'code',
	'name',
	'confidential',
	'settings_code',
	'representative_name',
	'registered_address',
	'time_zone',
	'true_as_of',
	'bank',
	'late_notice_minutes',
	'late_notice_policies'
] as const;

export default model('entity', {
	description: 'models.entity.description',
	icon: 'lucide:building-2',
	record_label: 'record.name',
	fields: {
		code: { kind: 'text', optional: true },
		name: { kind: 'text' },
		/** Strictly restricts all reads, writes, approvals, and alerts to HR Manager, Senior Management, and Admin only. */
		confidential: { kind: 'bool', default: false },
		/** The day this record's facts are true as of: correcting one works out every month from it again. */
		true_as_of: { kind: 'date', default: ALWAYS },
		settings_code: { kind: 'text' },
		representative_name: { kind: 'text', optional: true },
		registered_address: { kind: 'text', optional: true },
		/** Its law's, unless the company says another. */
		time_zone: { kind: 'text', format: 'zone' },
		/** A clock-in this many minutes after a rostered shift's start notifies `late_notice_policies`; empty sends none. */
		late_notice_minutes: { kind: 'int', min: 1, optional: true },
		late_notice_policies: {
			kind: 'enum',
			many: true,
			optional: true,
			values: LATE_NOTICE_POLICIES
		},
		bank: { kind: 'custom', of: 'bank', optional: true }
	},
	constraints: { code: { unique: ['code'] } },
	indexes: { search: { text: ['code', 'name'] } },
	queries: {
		default: {
			fields: 'all',
			changes: { fields: 'all' },
			hr_controllers: { fields: 'all', user_id: { fields: ['name', 'email'] } },
			pay_groups: { fields: 'all' },
			shift_definition: { fields: 'all' },
			employment: {
				fields: 'all',
				employee_id: { fields: 'all' },
				leave_catalog_entry: { fields: 'all' }
			}
		},
		row: { fields: 'all' },
		self_service: {
			fields: ['name', 'settings_code', 'time_zone']
		},
		kiosk: { fields: ['name', 'settings_code', 'time_zone'] },
		payroll: { fields: ['true_as_of', 'settings_code', 'time_zone'] }
	},
	create: {
		fields: columns,
		filled: { fields: ['time_zone'] },
		transform: function* (changes, ctx) {
			const blank = changes.findIndex(({ set }) => set.code != null && set.code.trim() === '');
			if (blank >= 0)
				return yield* ctx.refuse('errors.entity_code_blank', { row: blank, field: 'code' });
			const jurisdiction = yield* ctx.query.jurisdiction({
				name: 'default',
				where: { code: { in: changes.map(({ set }) => set.settings_code) } },
				limit: 1000
			});
			const sets = [];
			for (const [row, { set }] of changes.entries()) {
				const time_zone =
					set.time_zone ??
					jurisdiction.rows.find(({ code }) => code === set.settings_code)?.timezone;
				if (time_zone === undefined)
					return yield* ctx.refuse('errors.employment_no_law', { row, field: 'settings_code' });
				sets.push({ ...set, time_zone, ...(set.code == null ? {} : { code: set.code.trim() }) });
			}
			return sets;
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'entity', changes);
		}
	},
	update: {
		fields: columns,
		transform: function* (changes, ctx) {
			const blank = changes.findIndex(({ set }) => set.code != null && set.code.trim() === '');
			if (blank >= 0)
				return yield* ctx.refuse('errors.entity_code_blank', { row: blank, field: 'code' });
			// Never carry ordinary assignments into a new confidential scope.
			const restricting = changes.filter(
				({ before, after }) => !before.confidential && after.confidential
			);
			if (restricting.length) {
				const entity_hr_controller = yield* ctx.query.entity_hr_controller({
					name: 'row',
					where: { entity_id: { in: restricting.map(({ before }) => before.id) } },
					limit: 1
				});
				const held = entity_hr_controller.rows[0];
				if (held)
					return yield* ctx.refuse('errors.entity_confidential_no_controller', {
						row: changes.findIndex(({ before }) => before.id === held.entity_id),
						field: 'confidential'
					});
			}
			// a company with a dated change or a stint keeps its law
			const moving = changes.flatMap((change) =>
				change.changed('settings_code') ? [change.before.id] : []
			);
			// one change or stint of each company is enough to know it has any
			const linked = new Set<string>();
			if (moving.length > 0) {
				const theirs = {
					where: { entity_id: { in: moving } },
					aggregate: { by: ['entity_id'], count: true },
					limit: 10000
				} as const;
				const { changed, employed } = yield* Effect.all(
					{
						changed: ctx.query.entity_change({ name: 'row', ...theirs }),
						employed: ctx.query.employment({ name: 'kiosk', ...theirs })
					},
					{ concurrency: 'unbounded' }
				);
				for (const { key } of changed.rows) linked.add(key.entity_id);
				for (const { key } of employed.rows) linked.add(key.entity_id);
			}
			const row = changes.findIndex(({ before }) => linked.has(before.id));
			if (row >= 0)
				return yield* ctx.refuse('errors.entity_jurisdiction_linked', {
					row,
					field: 'settings_code'
				});
			return changes.map(({ set }) => (set.code == null ? set : { ...set, code: set.code.trim() }));
		},
		effect: function* (changes, ctx) {
			// a company's particulars change on the day they are written: its effects read that day as the row's first
			yield* applyRegisteredEffects(
				ctx,
				'update',
				'entity',
				changes.map(({ before, after }) => ({
					before,
					after: { ...after, effective_range: { from: ctx.today, to: null } }
				}))
			);
		}
	}
});
