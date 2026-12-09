import { app } from '@norbital-ai/fuselage';
export default app({
	banner: 'app-media/configuration.webp',
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:settings-2',
	pages: {
		products: {
			title: 'products.title',
			icon: 'lucide:package',
			landmarks: {
				products: { label: 'app.configuration.guide_products', model: 'products', access: 'read' },
				'products:new': {
					label: 'app.configuration.guide_new_product',
					model: 'products',
					access: 'create'
				}
			}
		},
		templates: {
			title: 'crm.section.templates',
			icon: 'lucide:files',
			landmarks: {
				templates: {
					label: 'app.configuration.guide_templates',
					model: 'template_documents',
					access: 'read'
				}
			}
		},
		sequences: {
			title: 'sequences.title',
			icon: 'lucide:list-ordered',
			landmarks: {
				sequences: {
					label: 'app.configuration.guide_sequences',
					model: 'sequences',
					access: 'read'
				},
				'sequences:new': {
					label: 'app.configuration.guide_new_sequence',
					model: 'sequences',
					access: 'create'
				}
			}
		}
	}
});
