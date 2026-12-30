import { policy } from '@norbital-ai/fuselage';

/** What `track_delivery` reads: a delivery's `tracking` query, found by its token. No one holds it but that call. */
export default policy({
	audience: 'system',
	description: 'Delivery tracking: read what a tracking token shows its customer.',
	grants: { deliveries: { queries: { tracking: {} } } }
});
