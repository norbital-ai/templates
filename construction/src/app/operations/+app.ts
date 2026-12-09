import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.operations.title',
	description: 'app.operations.description',
	icon: 'lucide:hard-hat',
	banner: 'app-media/construction_project_workspace-banner.webp',
	pages: {
		projects: {
			title: 'app.operations.page_projects',
			icon: 'lucide:building-2',
			landmarks: {
				projects: { label: 'app.operations.guide_projects', model: 'projects', access: 'read' },
				'projects:new': {
					label: 'app.operations.guide_new_project',
					model: 'projects',
					access: 'create'
				}
			}
		},
		partners: {
			title: 'app.operations.page_partners',
			icon: 'lucide:handshake',
			landmarks: {
				partners: { label: 'app.operations.guide_partners', model: 'contacts', access: 'read' }
			}
		}
	}
});
