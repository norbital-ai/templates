import { Effect } from 'effect';
import { policy, teams_holding } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'Background automation authority for messaging sync and filing, BIM costing, Autodesk syncs, and claim drafting.',
	grants: {
		projects: {
			read: true,
			update: {
				fields: ['bim_summary', 'bim_compliance', 'bim_status', 'bim_revision', 'bim_error']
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
				verdict: function* (_changes, ctx) {
					const [commercial, admins] = yield* Effect.all([
						teams_holding(ctx, 'construction_commercial'),
						teams_holding(ctx, 'construction_admin')
					]);
					const [first, ...rest] = [...new Set([...commercial, ...admins])].sort();
					if (first === undefined) return yield* ctx.refuse('errors.no_matrix_reviewer');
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
		sys_team: { read: true },
		sys_user: { read: true },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true }
	}
});
