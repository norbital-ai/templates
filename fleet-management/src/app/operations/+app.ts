import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.operations.title',
	description: 'app.operations.description',
	icon: 'lucide:navigation',
	policies: ['fleet_read', 'fleet_operations', 'fleet_configuration'],
	pages: {
		board: {
			title: 'app.operations.page_board',
			icon: 'lucide:map-pinned',
			landmarks: {
				mode: { label: 'app.operations.guide_mode', model: 'routes', access: 'create' },
				map: { label: 'app.operations.guide_map', model: 'vehicles', access: 'read' },
				live: { label: 'app.operations.guide_live', model: 'routes', access: 'read' },
				'stops:new': { label: 'app.operations.guide_stop', model: 'deliveries', access: 'create' },
				paste: {
					label: 'app.operations.guide_paste',
					model: 'deliveries',
					access: 'create',
					toolbar: 'stops'
				},
				plan: { label: 'app.operations.guide_plan', model: 'routes', access: 'create' }
			}
		},
		logs: {
			title: 'app.operations.page_logs',
			icon: 'lucide:clipboard-list',
			landmarks: {
				logs: { label: 'app.operations.guide_logs', model: 'vehicle_logs', access: 'read' }
			}
		}
	}
});
