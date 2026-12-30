import { app } from '@norbital-ai/fuselage';
/** FX hedges: where they stand at today's rate, their deals, documents, fixings, and bankers' proposals. */
export default app({
	title: 'app.hedging.title',
	description: 'app.hedging.description',
	icon: 'lucide:arrow-left-right',
	policies: ['treasury', 'finance', 'viewer'],
	pages: {
		overview: {
			title: 'app.hedging.overview',
			icon: 'lucide:layout-dashboard',
			landmarks: {
				position: { label: 'app.hedging.guide_position', model: 'fx_deal', access: 'read' }
			}
		},
		book: {
			title: 'app.hedging.book',
			icon: 'lucide:book-open',
			landmarks: {
				book: { label: 'app.hedging.guide_book', model: 'fx_deal', access: 'read' }
			}
		}
	}
});
