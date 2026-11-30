import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.operations.title',
	description: 'app.operations.description',
	icon: 'lucide:hard-hat',
	banner: 'app-media/construction_project_workspace-banner.webp',
	pages: {
		projects: { title: 'app.operations.page_projects', icon: 'lucide:building-2' },
		partners: { title: 'app.operations.page_partners', icon: 'lucide:handshake' }
	}
});
