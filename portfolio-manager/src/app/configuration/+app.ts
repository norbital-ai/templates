import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:sliders-horizontal',
	pages: {
		settings: {
			title: 'app.configuration.settings',
			icon: 'lucide:settings',
			landmarks: {
				settings: {
					label: 'app.configuration.guide_settings',
					model: 'portfolio_settings',
					access: 'upsert'
				}
			}
		}
	}
});
