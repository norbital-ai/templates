import { model } from '@norbital-ai/fuselage';

const createColumns = [
	'vehicle_id',
	'driver_id',
	'route_id',
	'delivery_id',
	'geofence_id',
	'alert_type',
	'severity',
	'recorded_at',
	'ended_at',
	'occurrence_count',
	'location',
	'measured_speed_kmh',
	'limit_kmh',
	'summary',
	'resolution_notes'
] as const;

const updateColumns = [
	'status',
	'severity',
	'ended_at',
	'occurrence_count',
	'measured_speed_kmh',
	'summary',
	'resolution_notes'
] as const;

/** Deduplicated operational alerts across telemetry, compliance, maintenance, fuel, and POD exceptions. */
export default model('fleet_alerts', {
	description:
		'Deduplicated operational alerts for overspeeding, geofence breaches, excessive idling, offline transponders, route delays, POD exceptions, compliance expiries, maintenance due, fuel anomalies, and DVIR safety defects.',
	icon: 'lucide:siren',
	record_label:
		"record.alert_number != null ? record.alert_number + ' · ' + record.summary : record.summary",
	fields: {
		alert_number: { kind: 'seq', pattern: 'ALT-{yyyy}-{000}' },
		alert_type: {
			kind: 'enum',
			values: [
				'overspeed',
				'geofence_enter',
				'geofence_exit',
				'excessive_idle',
				'offline',
				'route_delay',
				'delivery_exception',
				'compliance_expiry',
				'maintenance_due',
				'fuel_anomaly',
				'safety_defect'
			]
		},
		severity: {
			kind: 'enum',
			values: ['info', 'warning', 'critical'],
			default: 'warning'
		},
		status: {
			kind: 'state',
			initial: 'open',
			states: {
				open: { to: ['acknowledged', 'resolved'] },
				acknowledged: { to: ['resolved', 'open'] },
				resolved: { to: [], stamp: 'resolved_at' }
			}
		},
		recorded_at: { kind: 'instant' },
		ended_at: { kind: 'instant', optional: true },
		occurrence_count: { kind: 'int', min: 1, default: 1 },
		location: { kind: 'point', optional: true },
		measured_speed_kmh: { kind: 'decimal', scale: 1, optional: true },
		limit_kmh: { kind: 'decimal', scale: 1, optional: true },
		summary: { kind: 'text' },
		resolution_notes: { kind: 'text', format: 'markdown', optional: true },
		resolved_at: { kind: 'instant', optional: true },
		vehicle_id: {
			kind: 'ref',
			to: 'vehicles',
			inverse: 'fleet_alerts',
			on_delete: 'cascade'
		},
		driver_id: {
			kind: 'ref',
			to: 'drivers',
			inverse: 'fleet_alerts',
			optional: true,
			on_delete: 'set_null'
		},
		route_id: {
			kind: 'ref',
			to: 'routes',
			inverse: 'fleet_alerts',
			optional: true,
			on_delete: 'set_null'
		},
		delivery_id: {
			kind: 'ref',
			to: 'deliveries',
			inverse: 'fleet_alerts',
			optional: true,
			on_delete: 'set_null'
		},
		geofence_id: {
			kind: 'ref',
			to: 'geofences',
			inverse: 'fleet_alerts',
			optional: true,
			on_delete: 'set_null'
		}
	},
	constraints: {
		resolved_locked: {
			locked: { status: { eq: 'resolved' } },
			except: ['resolution_notes']
		}
	},
	indexes: {
		by_status_severity: { on: ['status', 'severity', 'recorded_at'] },
		by_vehicle: { on: ['vehicle_id', 'status'] },
		by_type_status: { on: ['alert_type', 'status'] },
		find: { text: ['alert_number', 'summary', 'resolution_notes'] }
	},
	outputs: {
		default: {
			fields: 'all',
			vehicle_id: { fields: ['registration_no', 'vehicle_name'] },
			driver_id: { fields: ['employee_code', 'full_name'] },
			route_id: { fields: ['route_number', 'title'] },
			delivery_id: { fields: ['delivery_number', 'consignee_name'] },
			geofence_id: { fields: ['code', 'name'] }
		}
	},
	create: { fields: [...createColumns] },
	update: { fields: [...updateColumns] }
});
