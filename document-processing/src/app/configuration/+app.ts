import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.configuration.title',
	description: 'app.configuration.description',
	icon: 'lucide:sliders-horizontal',
	banner: 'app-media/configuration.webp',
	policies: ['configuration'],
	pages: {
		document_types: {
			title: 'models.document_types.label',
			icon: 'lucide:file-cog',
			landmarks: {
				types: {
					label: 'app.configuration.guide_types',
					model: 'document_types',
					access: 'read'
				},
				'types:new': {
					label: 'app.configuration.guide_new_type',
					model: 'document_types',
					access: 'create'
				}
			}
		},
		lookup_tables: {
			title: 'models.lookup_tables.label',
			icon: 'lucide:table-properties',
			landmarks: {
				tables: {
					label: 'app.configuration.guide_tables',
					model: 'lookup_tables',
					access: 'read'
				},
				'tables:new': {
					label: 'app.configuration.guide_new_table',
					model: 'lookup_tables',
					access: 'create'
				}
			}
		}
	}
});
