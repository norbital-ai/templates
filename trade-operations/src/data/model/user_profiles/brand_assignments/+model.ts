import { model } from '@norbital-ai/fuselage';

/** A brand a member handles, kept on their profile. A brand may have several people, in any team. */
export default model('brand_assignments', {
	description: 'models.brand_assignments.description',
	record_label: 'record.brand.name',
	fields: {
		profile: { kind: 'ref', to: 'user_profiles', inverse: 'brands', owned: true },
		brand: { kind: 'ref', to: 'brands', inverse: 'people' }
	},
	constraints: { once: { unique: ['profile', 'brand'] } },
	queries: {
		default: {
			fields: 'all',
			brand: { fields: ['name'] },
			profile: {
				fields: ['user_id'],
				user_id: { fields: ['name', 'active'], team: { fields: ['policies'] } }
			}
		},
		row: { fields: 'all' }
	},
	create: { fields: 'all' },
	delete: {}
});
