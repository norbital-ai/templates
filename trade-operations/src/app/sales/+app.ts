import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.sales.title',
	description: 'app.sales.description',
	icon: 'lucide:shopping-bag',
	banner: 'app-media/orders-resin-banner.webp',
	pages: {
		orders: {
			title: 'component.sales_orders',
			icon: 'lucide:shopping-bag',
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
