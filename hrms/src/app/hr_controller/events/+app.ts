import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.events.title',
	description: 'app.events.description',
	icon: 'lucide:inbox',
	banner: 'app-media/scheduling-banner.webp',
	policies: ['manager', 'entity_hr_controller', 'hr_controller', 'hr_manager'],
	pages: {
		entries: {
			title: 'app.entries.title',
			icon: 'lucide:list-checks',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				tabs: { label: 'guide.entry_kinds', model: 'leave_catalog_entry', access: 'read' },
				list: { label: 'guide.entries', model: 'leave_catalog_entry', access: 'read' },
				'list:new': { label: 'guide.new_entry', model: 'leave_catalog_entry', access: 'create' },
				'list:actions': {
					label: 'guide.import_entries',
					model: 'leave_catalog_entry',
					access: 'create'
				}
			}
		},
		cases: {
			title: 'app.cases.title',
			icon: 'lucide:folder-open',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				list: { label: 'guide.cases', model: 'workplace_case_catalog_entry', access: 'read' },
				'list:new': {
					label: 'guide.new_case',
					model: 'workplace_case_catalog_entry',
					access: 'create'
				}
			}
		},
		work_events: {
			title: 'app.work_events.title',
			icon: 'lucide:cloud-sun',
			landmarks: {
				company: { scope: true, label: 'guide.company', model: 'entity', access: 'read' },
				list: { label: 'guide.work_events', model: 'work_event', access: 'read' },
				'list:new': { label: 'guide.new_work_event', model: 'work_event', access: 'create' }
			}
		}
	}
});
