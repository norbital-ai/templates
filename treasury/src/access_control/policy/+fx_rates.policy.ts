import { policy } from '@norbital-ai/fuselage';
/** What the official rates sync holds: the daily rates it writes. */
export default policy({
	audience: 'system',
	description: 'Rates feed: save the official daily exchange rates.',
	grants: {
		fx_rate: { read: true, create: {}, update: {} }
	}
});
