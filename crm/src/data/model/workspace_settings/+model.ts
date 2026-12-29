import { model } from '@norbital-ai/fuselage';
import { EMAIL_GUIDANCE } from '../../../service/outreach/+service.js';

export default model('workspace_settings', {
	description: 'models.workspace_settings.description',
	icon: 'lucide:settings-2',
	record_label: 'record.seller_name != null ? record.seller_name : "Workspace settings"',
	fields: {
		scope: { kind: 'enum', values: ['workspace'], default: 'workspace', hidden: true },
		seller_name: { kind: 'text', optional: true },
		offering_summary: { kind: 'text', format: 'markdown', optional: true },
		research_focus: { kind: 'text', format: 'markdown', optional: true },
		projects_prompt: { kind: 'text', format: 'markdown', optional: true },
		email_guidance: { kind: 'text', format: 'markdown', default: EMAIL_GUIDANCE },
		sender_name: { kind: 'text', optional: true },
		apollo_projects_variable: { kind: 'text', default: '{{potential_projects}}' },
		apollo_field_id: { kind: 'text', optional: true, hidden: true }
	},
	constraints: { one_workspace_settings: { unique: ['scope'] } },
	queries: {
		default: 'all',
		// what a lead's research reads: a cohort's launch saves its Apollo field here meanwhile
		research: {
			fields: [
				'seller_name',
				'offering_summary',
				'research_focus',
				'projects_prompt',
				'email_guidance',
				'sender_name'
			]
		}
	},
	create: { fields: { exclude: ['scope', 'apollo_field_id'] } },
	update: { fields: { exclude: ['scope'] } }
});
