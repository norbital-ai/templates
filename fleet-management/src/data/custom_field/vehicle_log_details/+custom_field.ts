import { custom_field } from '@norbital-ai/fuselage';
import { VEHICLE_LOG_DETAILS } from './shape.js';

/** Structured per-kind details for unified vehicle_logs (inspection, maintenance, fuel, incident). */
export default custom_field({
	description:
		'Kind-specific structured details for DVIR inspections, maintenance, fuel, or incidents.',
	shape: VEHICLE_LOG_DETAILS
});
