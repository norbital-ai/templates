import { policy } from '@norbital-ai/fuselage';
export default policy({
	audience: 'system',
	description: 'FX readers: read hedge documents and proposals into deals.',
	grants: {
		bank: { read: true },
		fx_document: { read: true, update: {} },
		fx_proposal: { read: true, update: {} },
		fx_deal: {
			read: true,
			create: {},
			update: { fields: ['ended_on'], fixings: { fields: ['fixing_rate'] } },
			delete: { where: { status: { eq: 'proposal' } } }
		},
		fx_fixing: { read: true }
	}
});
