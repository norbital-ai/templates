import { app } from '@norbital-ai/fuselage';

/**
 * Public customer delivery tracking page: consignees check live shipment ETA, vehicle status,
 * and signed Proof of Delivery confirmation by tracking token without exposing internal data.
 */
export default app({
	title: 'app.tracking.title',
	description: 'app.tracking.description',
	icon: 'lucide:package-search',
	audience: { public: ['fleet_tracking'] },
	pages: {
		status: { title: 'app.tracking.page_status', icon: 'lucide:map-pin', portal: true }
	}
});
