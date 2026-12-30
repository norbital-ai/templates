import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.warehouse',
	description: 'app.warehouse.description',
	icon: 'lucide:package',
	banner: 'app-media/warehouse-resin-banner.webp',
	policies: [
		'manager',
		'finance',
		'sales',
		'sales_all_orders',
		'procurement',
		'procurement_all_orders',
		'logistics'
	],
	pages: { stock: { title: 'component.warehouse', icon: 'lucide:package' } }
});
