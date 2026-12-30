import { app } from '@norbital-ai/fuselage';
export default app({
	title: 'app.payroll.runs_title',
	description: 'app.payroll.runs_description',
	icon: 'lucide:receipt',
	banner: 'app-media/entities-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		payroll: {
			title: 'app.payroll.runs_title',
			icon: 'lucide:receipt',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				list: { label: 'guide.runs', model: 'payroll_run', access: 'read' },
				'list:new': { label: 'guide.new_run', model: 'payroll_run', access: 'create' },
				'list:actions': { label: 'guide.run_files', model: 'payroll_run', access: 'read' }
			}
		}
	}
});
