import { policy } from '@norbital-ai/fuselage';

/** System access for cancelling earmarked drawdowns. */
export default policy({
	audience: 'system',
	description: 'Cancel earmarked drawdowns that will not be drawn.',
	grants: {
		drawdown: {
			read: true,
			update: {
				fields: ['status'],
				where: { status: { eq: 'earmarked' } },
				refuse: 'errors.finance_earmarks_only'
			}
		}
	}
});
