import { policy } from '@norbital-ai/fuselage';

const draft = { finding_id: { is: { status: { eq: 'PROPOSED' } } } } as const;

export default policy({
	audience: 'system',
	description: 'Research and draft statutory changes. Only HR can confirm findings.',
	grants: {
		jurisdiction: { read: true },
		jurisdiction_change: {
			read: true,
			create: { where: draft },
			update: { fields: ['law'], where: draft }
		},
		statutory_finding: {
			read: true,
			create: {},
			update: {
				where: { status: { eq: 'PROPOSED' } },
				moves: { status: ['PROPOSED->REJECTED'] }
			}
		},
		statutory_source: { read: true, create: {}, update: { moves: 'all' } }
	},
	tools: ['web_search']
});
