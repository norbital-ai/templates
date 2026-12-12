import { workspace } from '@norbital-ai/fuselage';
import { AUTOMATION_LIMITS, MEMBER_LIMITS } from './access_control/policy/grants.js';

/**
 * Multi-country HR and payroll. Money is stated in each row's own currency (a jurisdiction settings version names
 * it), so the workspace sets no default currency. The workspace keeps head office time (Singapore): what its pages show
 * and what "today" is. A company's own days and clock times follow its `time_zone`.
 */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en',
	languages: ['en', 'zh'],
	// statutory drift researches on the strong class; the host maps each class to a model
	ai: { embeddings: ['default'] },
	limits: {
		configuration_execution: AUTOMATION_LIMITS,
		employee: MEMBER_LIMITS,
		requester: MEMBER_LIMITS,
		hr_controller: MEMBER_LIMITS,
		entity_hr_controller: MEMBER_LIMITS,
		hr_manager: MEMBER_LIMITS,
		invitation_profile_automation: AUTOMATION_LIMITS,
		kiosk: MEMBER_LIMITS,
		manager: MEMBER_LIMITS,
		payroll_execution: AUTOMATION_LIMITS,
		senior_management: MEMBER_LIMITS,
		supervisor: MEMBER_LIMITS,
		team_leader: MEMBER_LIMITS
	}
});
