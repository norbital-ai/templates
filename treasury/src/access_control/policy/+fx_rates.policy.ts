import { policy } from '@norbital-ai/fuselage';
/** What the rates fetch holds: the connected account and the daily rates it writes. */
export default policy({
	description: 'Rates fetch: save the official daily exchange rates.',
	grants: {
		sys_integration: { read: true },
		fx_rate: { read: true, create: {}, update: {} }
	}
});
