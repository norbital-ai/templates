import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.orders',
	description: 'app.trade.description',
	icon: 'lucide:clipboard-list',
	banner: 'app-media/orders-resin-banner.webp',
	pages: {
		orders: {
			title: 'component.orders',
			icon: 'lucide:clipboard-list',
			landmarks: {
				orders: { label: 'app.trade.guide_orders', model: 'orders', access: 'read' },
				'orders:new': { label: 'app.trade.guide_new', model: 'orders', access: 'create' },
				link: {
					label: 'app.trade.guide_link',
					model: 'orders',
					access: 'update',
					toolbar: 'orders'
				}
			}
		}
	}
});
