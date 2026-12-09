import { tap } from '../jurisdiction/service/registrations.js';
import { model } from '@norbital-ai/fuselage';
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
	'bank',
	'source_reference',
	'late_notice_minutes',
	'late_notice_policies'
] as const;

export default model('entity', {
	description:
		'One company. Its own fields never change by date, so an edit is a correction; what changes from a date is an entity_change row.',
	icon: 'lucide:building-2',
	record_label: 'record.name',
	fields: {
		code: { kind: 'text', optional: true },
		name: { kind: 'text' },
		/** Strictly restricts all reads, writes, approvals, and alerts to HR Manager, Senior Management, and Admin only. */
		confidential: { kind: 'bool', default: false },
		settings_code: { kind: 'text' },
		representative_name: { kind: 'text', optional: true },
		registered_address: { kind: 'text', optional: true },
		time_zone: { kind: 'text', format: 'zone', optional: true },
		/** A clock-in this many minutes after a rostered shift's start notifies `late_notice_policies`; empty sends none. */
		late_notice_minutes: { kind: 'int', min: 1, optional: true },
		late_notice_policies: {
			kind: 'enum',
			many: true,
			optional: true,
			values: LATE_NOTICE_POLICIES
		},
		bank: { kind: 'custom', of: 'bank', optional: true },
		source_reference: { kind: 'text', optional: true }
	},
	constraints: { code: { unique: ['code'] } },
	indexes: { search: { text: ['code', 'name'] } },
	outputs: {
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
		self_service: {
			fields: ['name', 'settings_code', 'time_zone']
		},
		kiosk: {
			fields: ['name', 'settings_code', 'time_zone'],
			employment: {
				fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
				employee_id: {
					fields: [
						'name',
						'email',
						'phone',
						'face_embedding',
						'face_templates',
						'face_photo',
						'face_enrollment_status',
						'face_enrolled_at'
					]
				}
			}
		}
	},
	create: {
		fields: columns,
		transform: function* (changes, ctx) {
			const blank = changes.findIndex(({ set }) => set.code != null && set.code.trim() === '');
			if (blank >= 0)
				return yield* ctx.refuse('errors.entity_code_blank', { row: blank, field: 'code' });
			return changes.map(({ set }) => (set.code == null ? set : { ...set, code: set.code.trim() }));
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'entity',
				changes.map(({ after }) => ({ after }))
			);
		}
	},
	update: {
		fields: columns,
		transform: function* (changes, ctx) {
			const blank = changes.findIndex(({ set }) => set.code != null && set.code.trim() === '');
			if (blank >= 0)
				return yield* ctx.refuse('errors.entity_code_blank', { row: blank, field: 'code' });
			// a company with a dated change or a stint keeps its law
			const moving = changes.flatMap((change) =>
				change.changed('settings_code') ? [change.before.id] : []
			);
			// one change or stint of each company is enough to know it has any
			const linked = new Set<string>();
			if (moving.length > 0) {
				const { entity } = yield* ctx.query({
					entity: {
						where: { id: { in: moving } },
						fields: ['id'],
						limit: 10000,
						changes: { fields: ['id'], limit: 1 },
						employment: { fields: ['id'], limit: 1 }
					}
				});
				for (const row of entity.rows)
					if (row.changes.length > 0 || row.employment.length > 0) linked.add(row.id);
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
			// Turning an entity confidential strips any assigned entity-scoped HR controllers immediately.
			const newlyConfidential = changes
				.filter(({ before, after }) => !before.confidential && after.confidential)
				.map(({ after }) => after.id);
			if (newlyConfidential.length > 0) {
				const { entity_hr_controller } = yield* ctx.query({
					entity_hr_controller: {
						where: { entity_id: { in: newlyConfidential } },
						fields: ['id', 'revision'],
						limit: 10000
					}
				});
				if (entity_hr_controller.rows.length > 0) {
					yield* ctx.act({
						'entity_hr_controller.delete': entity_hr_controller.rows.map((row) => ({
							target: { id: row.id, revision: row.revision }
						}))
					});
				}
			}
			// a company's particulars change on the day they are written: its effects read that day as the row's first
			yield* tap(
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
