import { model } from '@norbital-ai/fuselage';

/**
 * Cached Google Routes drive times between ~1 km squares (`legOf` in `service/matching`). Populated
 * automatically by `check_drives` and `portal_quote`; missing legs fall back to Haversine.
 */
export default model('drive_times', {
	description: 'models.drive_times.description',
	icon: 'lucide:route',
	record_label: 'record.leg',
	fields: {
		leg: { kind: 'text', hidden: true },
		minutes: { kind: 'int', min: 0 }
	},
	constraints: { leg: { unique: ['leg'] } },
	queries: { default: 'all' },
	create: { fields: 'all' }
});
