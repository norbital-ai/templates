import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.settings.header_title',
	description: 'app.settings.header_description',
	icon: 'lucide:settings-2',
	banner: 'app-media/settings-banner.webp',
	pages: {
		settings: { title: 'app.settings.header_title', icon: 'lucide:settings-2' }
	}
});
