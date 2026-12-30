import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.field_ops_controller.title',
	description: 'app.field_ops_controller.header_description',
	icon: 'lucide:building-2',
	banner: 'app-media/field_ops_controller-banner.webp',
	policies: ['field_ops_controller'],
	pages: {
		dispatch: {
			title: 'app.field_ops_controller.tab_dispatch',
			icon: 'lucide:kanban',
			landmarks: {
				day: {
					scope: true,
					label: 'app.field_ops_controller.guide_day',
					model: 'job_assignments',
					access: 'read'
				},
				board: {
					label: 'app.field_ops_controller.guide_board',
					model: 'job_assignments',
					access: 'read'
				},
				'board:new': {
					label: 'app.field_ops_controller.guide_job',
					model: 'job_assignments',
					access: 'create'
				},
				map: { label: 'app.field_ops_controller.guide_map', model: 'sites', access: 'read' },
				import: {
					label: 'app.field_ops_controller.guide_import',
					model: 'job_assignments',
					access: 'create',
					toolbar: 'board'
				}
			}
		},
		sites: {
			title: 'app.field_ops_controller.tab_sites',
			icon: 'lucide:map-pinned',
			landmarks: {
				sites: { label: 'app.field_ops_controller.guide_sites', model: 'sites', access: 'read' }
			}
		},
		findings: {
			title: 'app.field_ops_controller.tab_findings',
			icon: 'lucide:shield-alert',
			landmarks: {
				findings: {
					label: 'app.field_ops_controller.guide_findings',
					model: 'suspicious_activity_logs',
					access: 'read'
				}
			}
		}
	}
});
