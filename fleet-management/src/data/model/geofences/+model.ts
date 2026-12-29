import { model } from '@norbital-ai/fuselage';
import { polygonCentroid } from '../../../service/geo/+service.ts';

export default model('geofences', {
	description: 'models.geofences.description',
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
	queries: {
		default: 'all',
		/** What a screen names a zone by. */
		label: { fields: ['code', 'name'] },
		/** The depots vehicles leave from. */
		depots: { fields: ['code', 'name', 'center', 'zone_type', 'active'] }
	},
	create: {
		fields: 'all',
		filled: { fields: ['center'] },
		transform: function* (changes, ctx) {
			const sets = [];
			for (const { set, after } of changes) {
				if (after.shape === 'polygon') {
					const boundary = after.boundary ?? [];
					if (boundary.length < 3) {
						return yield* ctx.refuse('errors.polygon_min_vertices', { field: 'boundary' });
					}
					const centroid = polygonCentroid(boundary);
					if (centroid === null) {
						return yield* ctx.refuse('errors.polygon_min_vertices', { field: 'boundary' });
					}
					sets.push({ ...set, center: centroid });
					continue;
				}
				if (after.center == null) {
					return yield* ctx.refuse('errors.geofence_center_required', { field: 'center' });
				}
				sets.push({ ...set, center: after.center, boundary: null });
			}
			return sets;
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes, ctx) {
			const sets = [];
			const deactivatedIds: (typeof changes)[number]['after']['id'][] = [];
			for (const c of changes) {
				if (c.changed('active') && !c.after.active) {
					deactivatedIds.push(c.after.id);
				}
				if (c.after.shape === 'polygon') {
					const boundary = c.after.boundary ?? [];
					if (boundary.length < 3) {
						return yield* ctx.refuse('errors.polygon_min_vertices', { field: 'boundary' });
					}
					const centroid = polygonCentroid(boundary);
					sets.push({
						...c.set,
						...(centroid !== null ? { center: centroid } : {})
					});
					continue;
				}
				sets.push({
					...c.set,
					...(c.after.boundary != null ? { boundary: null } : {})
				});
			}

			if (deactivatedIds.length === 0) return sets;
			const deactivatedSet = new Set(deactivatedIds);
			const vehicles = yield* ctx.query.vehicles({
				name: 'zones',
				where: { active_geofences: { is_null: false } },
				limit: 5_000,
				as_of: 'write'
			});
			const vehicleUpdates = vehicles.rows.flatMap((v) => {
				const current = v.active_geofences ?? [];
				if (!current.some((id) => deactivatedSet.has(id))) return [];
				const remaining = current.filter((id) => !deactivatedSet.has(id));
				return [
					{
						target: { id: v.id, revision: v.revision },
						set: { active_geofences: remaining }
					}
				];
			});
			if (vehicleUpdates.length === 0) return sets;
			return { sets, with: { vehicles: { update: vehicleUpdates } } };
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const deletedIds = new Set(changes.map((c) => c.before.id));
			const vehicles = yield* ctx.query.vehicles({
				name: 'zones',
				where: { active_geofences: { is_null: false } },
				limit: 5_000,
				as_of: 'write'
			});
			const vehicleUpdates = vehicles.rows.flatMap((v) => {
				const current = v.active_geofences ?? [];
				if (!current.some((id) => deletedIds.has(id))) return [];
				return [
					{
						target: { id: v.id, revision: v.revision },
						set: { active_geofences: current.filter((id) => !deletedIds.has(id)) }
					}
				];
			});
			if (vehicleUpdates.length === 0) return;
			return { with: { vehicles: { update: vehicleUpdates } } };
		}
	}
});
