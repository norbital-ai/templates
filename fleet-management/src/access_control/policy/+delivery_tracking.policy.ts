import { policy } from '@norbital-ai/fuselage';

/** What `track_delivery` reads: a delivery's `tracking` output, found by its token. No one holds it but that call. */
export default policy({
	description: 'Delivery tracking: read what a tracking token shows its customer.',
	grants: { deliveries: { outputs: { tracking: {} } } }
});
