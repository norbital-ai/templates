import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.field_ops_controller.title',
	description: 'app.field_ops_controller.header_description',
	icon: 'lucide:building-2',
	banner: 'app-media/field_ops_controller-banner.webp',
	pages: {
		dispatch: { title: 'app.field_ops_controller.tab_dispatch', icon: 'lucide:kanban' },
		sites: { title: 'app.field_ops_controller.tab_sites', icon: 'lucide:map-pinned' }
	}
});
