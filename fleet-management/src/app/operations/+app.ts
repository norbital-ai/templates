import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.operations.title',
	description: 'app.operations.description',
	icon: 'lucide:navigation',
	pages: {
		live: { title: 'app.operations.page_live', icon: 'lucide:map-pinned' },
		vehicles: { title: 'app.operations.page_vehicles', icon: 'lucide:truck' },
		routes: { title: 'app.operations.page_routes', icon: 'lucide:route' },
		deliveries: { title: 'app.operations.page_deliveries', icon: 'lucide:package-check' },
		logs: { title: 'app.operations.page_logs', icon: 'lucide:clipboard-list' },
		alerts: { title: 'app.operations.page_alerts', icon: 'lucide:siren' }
	}
});
