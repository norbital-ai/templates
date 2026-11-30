import { group } from '@norbital-ai/fuselage';

/**
 * Everything the HR team runs for one legal entity. Operational apps scope themselves to an entity; Settings scopes by jurisdiction.
 * `capabilities.apps: ['hr_controller']` reaches every app under this group.
 */
export default group({
	title: 'app.hr_controller.title',
	description: 'app.hr_controller.description',
	icon: 'lucide:briefcase-business',
	default_child: 'dashboard'
});
