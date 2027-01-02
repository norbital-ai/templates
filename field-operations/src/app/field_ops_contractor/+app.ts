import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.field_ops_contractor.title',
	description: 'app.field_ops_contractor.header_description',
	icon: 'lucide:hard-hat',
	banner: 'app-media/field_ops_contractor-banner.webp',
	policies: ['field_ops_controller', 'field_ops_contractor', 'field_ops_whatsapp'],
	pages: {
		jobs: {
			title: 'app.field_ops_contractor.dispatched_jobs',
			icon: 'lucide:hard-hat',
			landmarks: {
				jobs: {
					label: 'app.field_ops_contractor.guide_jobs',
					model: 'job_assignments',
					access: 'read'
				}
			}
		}
	}
});
