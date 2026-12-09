import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'component.partners',
	description: 'app.partners.description',
	icon: 'lucide:building-2',
	banner: 'app-media/partners-resin-banner.webp',
	pages: {
		parties: { title: 'component.partners', icon: 'lucide:building-2' },
		credit: {
			title: 'component.credit_exceptions',
			icon: 'lucide:shield-alert',
			landmarks: {
				releases: {
					label: 'app.partners.guide_releases',
					model: 'credit_releases',
					access: 'read'
				}
			}
		}
	}
});
