import { policy } from '@norbital-ai/fuselage';

/** Commercial & QS authority: contracts, variations, PO/DO/Invoices/Claims, ad-hoc costs, Item Matrix, BIM cost estimation, and comments on tasks. */
export default policy({
	description:
		'Commercial writes for contracts/variations, PO/DO/invoices/claims, ad-hoc costs, quantifiable item matrix, and BIM cost estimation.',
	grants: {
		projects: {
			read: true,
			update: {
				fields: [
					'currency',
					'bim_takeoff',
					'bim_takeoff_views',
					'gfa_m2',
					'building_typology',
					'green_mark_target',
					'sustainability_assessor',
					'bca_project_ref',
					'submission_gateway',
					'qualified_person',
					'bim_manager',
					'bep_version',
					'conquas_band_target'
				]
			}
		},
		// a takeoff stored here moves the BIM tasks' element ids with it, in the same write
		tasks: { read: true, update: { fields: ['bim_express_ids'] } },
		contracts: { read: true, create: {}, update: { moves: 'all' } },
		commercial_documents: { read: true, create: {}, update: { moves: 'all' } },
		adhoc_costs: { crud: true, update: { moves: 'all' } },
		cost_estimates: { read: true, create: {}, update: { moves: 'all' } },
		item_matrix: { crud: true },
		bim_settings: { read: true, create: {}, update: {} },
		sop_rules: { crud: true },
		report_templates: { read: true, create: {}, update: { moves: 'all' } },
		sustainability_logs: { crud: true },
		contacts: { read: true, create: {}, update: {} },
		asset_mappings: {
			read: true,
			update: {
				fields: ['item_id', 'ifc_class', 'continuity', 'service', 'review_status', 'note']
			}
		},
		// Commercial & QS members log polymorphic activities across projects, tasks, contracts, and business partners.
		activities: { read: true, create: {}, update: {} }
	},
	capabilities: {
		automations: ['generate_payment_claim', 'analyze_bim_file']
	}
});
