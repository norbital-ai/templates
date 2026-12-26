import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Lets the credit release links job mirror affected orders from each credit release.',
	grants: {
		credit_releases: { read: true },
		orders: { read: true },
		credit_release_orders: { read: true, create: {} }
	}
});
