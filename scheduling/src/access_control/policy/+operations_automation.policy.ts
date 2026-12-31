import { policy } from '@norbital-ai/fuselage';

/**
 * Background automation authority for operations RPCs and jobs: booking creation/cancellation,
 * appointment cancellation/rebooking/recommendations, portal request conversion, provider
 * deactivation, and customer PDPA erasure.
 */
export default policy({
	audience: 'system',
	extends: ['operations'],
	description:
		'Operations automations: book, cancel, rebook, recommend, convert requests, deactivate providers, and erase customer personal data.',
	grants: {}
});
