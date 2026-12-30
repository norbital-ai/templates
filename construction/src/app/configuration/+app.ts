import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:settings-2',
	policies: ['construction_delivery', 'construction_commercial', 'construction_admin'],
	pages: {
		item_matrix: {
			title: 'item_matrix.title',
			icon: 'lucide:table-2',
			landmarks: {
				items: { label: 'app.configuration.guide_items', model: 'item_matrix', access: 'read' }
			}
		},
		bim_compliance: {
			title: 'bim_compliance.nav_title',
			icon: 'lucide:shield-check',
			landmarks: {
				rules: { label: 'app.configuration.guide_rules', model: 'sop_rules', access: 'read' }
			}
		},
		report_templates: {
			title: 'reports.nav_title',
			icon: 'lucide:file-spreadsheet',
			landmarks: {
				templates: {
					label: 'app.configuration.guide_templates',
					model: 'report_templates',
					access: 'read'
				}
			}
		}
	}
});
