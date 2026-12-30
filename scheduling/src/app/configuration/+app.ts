import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:settings',
	banner: 'app-media/configuration-banner.webp',
	policies: ['operations'],
	pages: {
		services: {
			title: 'app.configuration.tab_services',
			icon: 'lucide:briefcase',
			landmarks: {
				services: { label: 'app.configuration.guide_services', model: 'services', access: 'read' },
				'services:new': {
					label: 'app.configuration.guide_new_service',
					model: 'services',
					access: 'create'
				}
			}
		},
		providers: {
			title: 'app.configuration.tab_providers',
			icon: 'lucide:users',
			landmarks: {
				providers: {
					label: 'app.configuration.guide_providers',
					model: 'providers',
					access: 'read'
				},
				'providers:new': {
					label: 'app.configuration.guide_new_provider',
					model: 'providers',
					access: 'create'
				}
			}
		},
		settings: {
			title: 'app.configuration.tab_settings',
			icon: 'lucide:sliders-horizontal',
			landmarks: {
				rules: {
					label: 'app.configuration.guide_rules',
					model: 'scheduling_settings',
					access: 'update'
				}
			}
		}
	}
});
