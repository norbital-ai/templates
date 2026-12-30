import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.partners',
	description: 'app.partners.description',
	icon: 'lucide:building-2',
	banner: 'app-media/partners-resin-banner.webp',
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
		parties: { title: 'component.partners', icon: 'lucide:building-2' }
	}
});
