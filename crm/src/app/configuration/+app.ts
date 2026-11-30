import { app } from '@norbital-ai/fuselage';
export default app({
	banner: 'app-media/configuration.webp',
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:settings-2',
	pages: {
		products: { title: 'products.title', icon: 'lucide:package' },
		templates: { title: 'crm.section.templates', icon: 'lucide:files' },
		sequences: { title: 'sequences.title', icon: 'lucide:list-ordered' }
	}
});
