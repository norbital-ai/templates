import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.dashboard',
	description: 'app.dashboard.description',
	icon: 'lucide:layout-dashboard',
	banner: 'app-media/dashboard-resin-banner.webp',
	policies: [
		'manager',
		'finance',
		'sales',
		'sales_all_orders',
		'procurement',
		'procurement_all_orders',
		'logistics'
	],
	pages: {
		dashboard: {
			title: 'component.dashboard',
			icon: 'lucide:layout-dashboard',
			landmarks: {
				queue: { label: 'app.dashboard.guide_queue', model: 'orders', access: 'read' },
				worklist: { label: 'app.dashboard.guide_worklist', model: 'orders', access: 'read' },
				profile: { label: 'app.dashboard.guide_profile', model: 'user_profiles', access: 'read' }
			}
		}
	}
});
