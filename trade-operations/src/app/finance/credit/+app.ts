import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.credit_exceptions',
	description: 'reports.credit.releases_scope',
	icon: 'lucide:shield-alert',
	banner: 'app-media/partners-resin-banner.webp',
	policies: ['manager', 'finance', 'sales', 'sales_all_orders', 'procurement_all_orders'],
	pages: {
		credit: {
			title: 'component.credit_exceptions',
			icon: 'lucide:shield-alert',
			landmarks: {
				releases: {
					label: 'app.partners.guide_releases',
					model: 'credit_releases',
					access: 'read'
				}
			}
		}
	}
});
