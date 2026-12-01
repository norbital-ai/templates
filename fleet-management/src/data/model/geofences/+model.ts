import { model } from '@norbital-ai/fuselage';

const columns = [
	'code',
	'name',
	'zone_type',
	'shape',
	'center',
	'radius_m',
	'boundary',
	'speed_limit_kmh',
	'max_idle_minutes',
	'alert_on_enter',
	'alert_on_exit',
	'active',
	'notes'
] as const;

/** Circle or polygon geographic zones with speed limits, idle limits, and enter/exit alerting. */
export default model('geofences', {
	description:
		'Circle and polygon GPS geofences (depots, job sites, corridors, restricted zones, customer hubs) with zone speed limits, max idle thresholds, and entry/exit alert triggers.',
	icon: 'lucide:radar',
	record_label: "record.code + ' · ' + record.name",
	fields: {
		code: { kind: 'text' },
		name: { kind: 'text' },
		zone_type: {
			kind: 'enum',
			values: ['depot', 'job_site', 'customer', 'corridor', 'restricted'],
			default: 'depot'
		},
		shape: {
			kind: 'enum',
			values: ['circle', 'polygon'],
			default: 'circle'
		},
		center: { kind: 'point' },
		radius_m: { kind: 'int', min: 25, default: 250 },
		boundary: { kind: 'custom', of: 'geofence_boundary', optional: true },
		speed_limit_kmh: { kind: 'decimal', scale: 1, optional: true },
		max_idle_minutes: { kind: 'int', min: 1, optional: true },
		alert_on_enter: { kind: 'bool', default: false },
		alert_on_exit: { kind: 'bool', default: false },
		active: { kind: 'bool', default: true },
		notes: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: {
		code: { unique: ['code'], import_key: true },
		positive_speed_limit: {
			check: {
				or: [{ speed_limit_kmh: { is_null: true } }, { speed_limit_kmh: { gt: 0 } }]
			}
		}
	},
	indexes: {
		by_active: { on: ['active', 'zone_type'] },
		find: { text: ['code', 'name', 'notes'] }
	},
	outputs: {
		default: { fields: 'all' }
	},
	create: {
		fields: [...columns],
		transform: function* (changes, ctx) {
			for (const { after } of changes) {
				if (after.shape === 'polygon' && (after.boundary?.length ?? 0) < 3) {
					return yield* ctx.refuse('errors.polygon_min_vertices', { field: 'boundary' });
				}
			}
			return changes.map((c) => c.set);
		}
	},
	update: {
		fields: [...columns],
		transform: function* (changes, ctx) {
			for (const { after } of changes) {
				if (after.shape === 'polygon' && (after.boundary?.length ?? 0) < 3) {
					return yield* ctx.refuse('errors.polygon_min_vertices', { field: 'boundary' });
				}
			}
			return changes.map((c) => c.set);
		}
	},
	delete: {}
});
