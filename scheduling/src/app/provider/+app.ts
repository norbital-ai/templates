import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.provider.title',
	description: 'app.provider.description',
	icon: 'lucide:clipboard-check',
	banner: 'app-media/provider-banner.webp',
	policies: ['operations', 'provider'],
	requires: ['notifications'],
	pages: {
		today: {
			title: 'app.provider.tab_today',
			icon: 'lucide:sun',
			landmarks: {
				day: {
					scope: true,
					label: 'app.provider.guide_day',
					model: 'appointments',
					access: 'read'
				},
				shift: { label: 'app.provider.guide_shift', model: 'appointments', access: 'update' },
				route: { label: 'app.provider.guide_route', model: 'appointments', access: 'update' }
			}
		}
	}
});
