import { app } from '@norbital-ai/fuselage';
/** Purchasing: purchase orders raised on suppliers with their invoices, and their financing requests. */
export default app({
	title: 'app.purchasing.title',
	description: 'app.purchasing.description',
	icon: 'lucide:file-text',
	banner: 'app-media/purchasing.webp',
	policies: ['treasury', 'finance', 'purchasing', 'viewer'],
	pages: {
		purchase_orders: {
			title: 'app.purchasing.purchase_orders',
			icon: 'lucide:file-text',
			landmarks: {
				orders: { label: 'app.purchasing.guide_orders', model: 'purchase_order', access: 'read' },
				'orders:new': {
					label: 'app.purchasing.guide_order_new',
					model: 'purchase_order',
					access: 'create'
				}
			}
		},
		facility_forms: {
			title: 'app.purchasing.facility_forms',
			icon: 'lucide:file-signature',
			landmarks: {
				forms: { label: 'app.purchasing.guide_forms', model: 'facility_form', access: 'read' },
				'forms:new': {
					label: 'app.purchasing.guide_form_new',
					model: 'facility_form',
					access: 'create'
				}
			}
		}
	}
});
