import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.commission',
	description: 'app.commission.description',
	icon: 'lucide:hand-coins',
	banner: 'app-media/analysis-resin-banner.webp',
	policies: ['manager', 'finance'],
	pages: { statements: { title: 'component.commission', icon: 'lucide:hand-coins' } }
});
