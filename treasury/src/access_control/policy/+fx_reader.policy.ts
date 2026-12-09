import { policy } from '@norbital-ai/fuselage';
/** What the hedge readers hold: documents and proposals, the deals they file or create, and the bank list. */
export default policy({
	description: 'FX readers: read hedge documents and proposals into deals.',
	grants: {
		bank: { read: true },
		fx_document: { read: true, update: {} },
		fx_proposal: { read: true, update: {} },
		fx_deal: {
			crud: true,
			update: { fields: ['ended_on'], fixings: { fields: ['fixing_rate'] } }
		},
		fx_fixing: { read: true }
	}
});
