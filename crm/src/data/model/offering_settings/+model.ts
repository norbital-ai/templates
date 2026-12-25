import { model } from '@norbital-ai/fuselage';

/**
 * Runtime workspace offering & research configuration (one row): who the team is, what it sells, and how
 * `research_lead` qualifies leads against its `products`.
 */
export default model('offering_settings', {
	description: 'models.offering_settings.description',
	icon: 'lucide:sparkles',
	record_label: 'record.seller_name != null ? record.seller_name : "Seller profile"',
	fields: {
		scope: { kind: 'enum', values: ['workspace'], default: 'workspace', hidden: true },
		seller_name: { kind: 'text', optional: true },
		offering_summary: { kind: 'text', format: 'markdown', optional: true },
		research_focus: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: { one_offering_settings: { unique: ['scope'] } },
	queries: { default: 'all' },
	create: { fields: { exclude: ['scope'] } },
	update: { fields: { exclude: ['scope'] } }
});
