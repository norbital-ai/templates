import { custom_field } from '@norbital-ai/fuselage';

/** Structured per-kind details for unified vehicle_logs (inspection, maintenance, fuel, incident). */
export default custom_field({
	description:
		'Kind-specific structured details for DVIR inspections, maintenance, fuel, or incidents.',
	shape: {
		kind: 'union',
		by: 'kind',
		arms: {
			inspection: {
				inspection_result: {
					kind: 'enum',
					values: ['pass', 'minor_defect', 'critical_defect'],
					optional: true
				},
				tires_ok: { kind: 'bool', optional: true },
				brakes_ok: { kind: 'bool', optional: true },
				lights_ok: { kind: 'bool', optional: true },
				fluids_ok: { kind: 'bool', optional: true },
				safety_kit_ok: { kind: 'bool', optional: true },
				defect_notes: { kind: 'text', optional: true }
			},
			maintenance: {
				service_type: {
					kind: 'enum',
					values: ['preventive', 'corrective', 'tyre', 'body', 'statutory_inspection'],
					optional: true
				},
				vendor_name: { kind: 'text', optional: true },
				invoice_ref: { kind: 'text', optional: true },
				next_service_km: { kind: 'number', min: 0, optional: true },
				next_service_date: { kind: 'date', optional: true }
			},
			fuel: {
				fuel_liters: { kind: 'number', min: 0, optional: true },
				unit_price: { kind: 'number', min: 0, optional: true },
				station_name: { kind: 'text', optional: true },
				km_per_liter: { kind: 'number', min: 0, optional: true },
				toll_ref: { kind: 'text', optional: true }
			},
			incident: {
				incident_type: {
					kind: 'enum',
					values: ['traffic_summons', 'accident', 'breakdown', 'cargo_damage'],
					optional: true
				},
				reference_no: { kind: 'text', optional: true },
				authority_or_insurer: { kind: 'text', optional: true },
				demerit_points: { kind: 'int', min: 0, optional: true },
				due_date: { kind: 'date', optional: true }
			}
		}
	}
});
