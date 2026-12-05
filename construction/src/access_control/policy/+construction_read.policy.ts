import { policy } from '@norbital-ai/fuselage';

/** Shared read access across construction operations surfaces. */
export default policy({
	description:
		'Read access across projects, contracts, commercial documents (PO/DO/invoices/claims), ad-hoc costs, tasks, polymorphic activities, filed documents, BIM cost estimates, item matrix, messages, and contacts.',
	capabilities: { apps: ['operations'] },
	grants: {
		projects: { read: true },
		contracts: { read: true },
		commercial_documents: { read: true },
		adhoc_costs: { read: true },
		tasks: { read: true },
		activities: { read: true },
		project_files: { read: true },
		cost_estimates: { read: true },
		item_matrix: { read: true },
		bim_settings: { read: true },
		sop_rules: { read: true },
		report_templates: { read: true },
		sustainability_logs: { read: true },
		asset_mappings: { read: true },
		contacts: { read: true },
		project_messages: { read: true },
		sys_user: { read: true }
	}
});
