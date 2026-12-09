import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:sliders-horizontal',
	pages: {
		vehicles: {
			title: 'app.configuration.page_vehicles',
			icon: 'lucide:truck',
			landmarks: {
				vehicles: { label: 'app.configuration.guide_vehicles', model: 'vehicles', access: 'read' }
			}
		},
		drivers: {
			title: 'app.configuration.page_drivers',
			icon: 'lucide:user-round',
			landmarks: {
				drivers: { label: 'app.configuration.guide_drivers', model: 'drivers', access: 'read' }
			}
		},
		geofences: {
			title: 'app.configuration.page_geofences',
			icon: 'lucide:radar',
			landmarks: {
				zones: { label: 'app.configuration.guide_zones', model: 'geofences', access: 'read' }
			}
		},
		logs: {
			title: 'app.configuration.page_logs',
			icon: 'lucide:clipboard-list',
			landmarks: {
				logs: { label: 'app.configuration.guide_logs', model: 'vehicle_logs', access: 'read' }
			}
		}
	}
});
