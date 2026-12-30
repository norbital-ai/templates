import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.delivery_orders.title',
	description: 'app.delivery_orders.description',
	icon: 'lucide:truck',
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
	pages: { delivery_orders: { title: 'app.delivery_orders.title', icon: 'lucide:truck' } }
});
