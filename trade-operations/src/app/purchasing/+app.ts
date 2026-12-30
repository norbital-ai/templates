import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.purchasing.title',
	description: 'app.purchasing.description',
	icon: 'lucide:shopping-cart',
	banner: 'app-media/orders-resin-banner.webp',
	policies: [
		'manager',
		'finance',
		'sales_all_orders',
		'procurement',
		'procurement_all_orders',
		'logistics'
	],
	pages: {
		orders: {
			title: 'component.purchase_orders',
			icon: 'lucide:shopping-cart',
			landmarks: {
				orders: { label: 'app.trade.guide_orders', model: 'orders', access: 'read' },
				'orders:new': { label: 'app.trade.guide_new', model: 'orders', access: 'create' },
				'orders:link': {
					label: 'app.trade.guide_link',
					model: 'orders',
					access: 'update',
					toolbar: 'orders'
				}
			}
		}
	}
});
