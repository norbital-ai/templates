import { model } from '@norbital-ai/fuselage';

/** Links a grouped customer credit release case to every sales order touched by its affected delivery orders. */
export default model('credit_release_orders', {
	description: 'models.credit_release_orders.description',
	record_label: 'record.order.number',
	fields: {
		release: {
			kind: 'ref',
			to: 'credit_releases',
			inverse: 'order_links',
			on_delete: 'cascade'
		},
		order: {
			kind: 'ref',
			to: 'orders',
			inverse: 'credit_release_links',
			on_delete: 'cascade'
		}
	},
	queries: {
		default: { fields: 'all', order: { fields: ['number', 'owner'] } },
		row: { fields: 'all' }
	},
	create: { fields: 'all' },
	constraints: {
		release_order_unique: { unique: ['release', 'order'] }
	}
});
