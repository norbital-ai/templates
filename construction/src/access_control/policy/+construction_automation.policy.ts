import { policy } from '@norbital-ai/fuselage';

/** Background system authority for WhatsApp/email sync and filing, BIM costing, Autodesk syncs, and claim drafting. */
export default policy({
	description:
		'Background automation authority for messaging sync and filing, BIM costing, Autodesk syncs, and claim drafting.',
	grants: {
		projects: {
			read: true,
			update: {
				fields: ['bim_summary', 'bim_compliance', 'bim_costing_dirty', 'bim_costing_error']
			}
		},
		contracts: { read: true, create: {}, update: { moves: 'all' } },
		commercial_documents: { read: true, create: {}, update: { moves: 'all' } },
		adhoc_costs: { read: true },
		tasks: { read: true, create: {}, update: { moves: 'all' } },
		activities: { read: true, create: {}, update: {} },
		project_files: { read: true, create: {}, update: { moves: 'all' } },
		cost_estimates: { read: true, create: {}, update: { moves: 'all' } },
		item_matrix: {
			read: true,
			create: {
				// A System 2 proposal waits for a team holding commercial authority before it prices anything.
				verdict: function* (_changes, ctx) {
					const { sys_team } = yield* ctx.query({
						sys_team: { where: { policies: { has: 'construction_commercial' } }, fields: ['id'] }
					});
					const [first, ...rest] = sys_team.rows.map((team) => team.id);
					if (!first) return yield* ctx.refuse('errors.no_matrix_reviewer');
					return ctx.approve({
						steps: [{ name: 'Item Matrix proposal review', teams: [first, ...rest] }]
					});
				}
			}
		},
		asset_mappings: { read: true, create: {}, update: {} },
		bim_settings: { read: true },
		sop_rules: { read: true },
		report_templates: { read: true },
		sustainability_logs: { read: true },
		contacts: { read: true },
		project_messages: { read: true, create: {}, update: {} },
		sys_user: { read: true },
		sys_team: { read: true },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true }
	}
});
