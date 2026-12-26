import { model } from '@norbital-ai/fuselage';

export default model('sustainability_logs', {
	icon: 'lucide:leaf',
	record_label:
		"record.reporting_period != null ? record.reporting_period.from + (record.reporting_period.to != null ? ' – ' + record.reporting_period.to : '') : 'Site log'",
	description: 'models.sustainability_logs.description',
	fields: {
		project_id: { kind: 'ref', to: 'projects', inverse: 'sustainability_logs', owned: true },
		reporting_period: { kind: 'period', of: 'date' },
		electricity_kwh: { kind: 'decimal', scale: 2, default: 0 },
		diesel_litres: { kind: 'decimal', scale: 2, default: 0 },
		transport_tco2e: { kind: 'decimal', scale: 3, default: 0 },
		water_m3: { kind: 'decimal', scale: 2, default: 0 },
		newater_m3: { kind: 'decimal', scale: 2, default: 0 },
		waste_generated_t: { kind: 'decimal', scale: 2, default: 0 },
		waste_diverted_t: { kind: 'decimal', scale: 2, default: 0 },
		waste_hazardous_t: { kind: 'decimal', scale: 2, default: 0 },
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		non_negative_energy: {
			check: {
				electricity_kwh: { gte: 0 },
				diesel_litres: { gte: 0 },
				transport_tco2e: { gte: 0 }
			}
		},
		non_negative_water_waste: {
			check: {
				water_m3: { gte: 0 },
				newater_m3: { gte: 0 },
				waste_generated_t: { gte: 0 },
				waste_diverted_t: { gte: 0 },
				waste_hazardous_t: { gte: 0 }
			}
		},
		valid_newater_portion: {
			check: { newater_m3: { lte: { field: 'water_m3' } } }
		},
		valid_waste_diverted: {
			check: { waste_diverted_t: { lte: { field: 'waste_generated_t' } } }
		},
		valid_waste_hazardous: {
			check: { waste_hazardous_t: { lte: { field: 'waste_generated_t' } } }
		}
	},
	indexes: {
		by_project: { on: ['project_id'] }
	},
	queries: {
		default: {
			fields: 'all',
			project_id: { fields: ['project_name', 'project_number'] }
		}
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
