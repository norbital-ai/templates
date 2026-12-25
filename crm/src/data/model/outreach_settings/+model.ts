import { model } from '@norbital-ai/fuselage';
import { EMAIL_GUIDANCE } from '../../../lib/outreach.js';

/**
 * The workspace's cold-outreach settings, one row edited in Settings (or by Norbius): the prompt `research_lead` proposes
 * each company's potential projects with (`prompt_version` counts its edits, and every proposal records the version that
 * made it), the `email_guidance` it drafts a lead's first email with (tone, length, what to offer, sign-off), the
 * `{{sender_name}}` a sequence renders, and the Apollo placeholder `{{potential_projects}}` becomes in the steps
 * `launch_cohort` pushes. `apollo_field_id` is the Apollo contact custom field `launch_cohort` created for the rendered
 * bullets.
 */
export default model('outreach_settings', {
	description: 'models.outreach_settings.description',
	icon: 'lucide:send',
	record_label: "'Outreach settings'",
	fields: {
		scope: { kind: 'enum', values: ['workspace'], default: 'workspace', hidden: true },
		projects_prompt: { kind: 'text', format: 'markdown' },
		prompt_version: { kind: 'int', min: 1, default: 1 },
		email_guidance: { kind: 'text', format: 'markdown', default: EMAIL_GUIDANCE },
		sender_name: { kind: 'text', optional: true },
		apollo_projects_variable: { kind: 'text', default: '{{potential_projects}}' },
		apollo_field_id: { kind: 'text', optional: true, hidden: true }
	},
	constraints: { one_outreach_settings: { unique: ['scope'] } },
	queries: {
		default: 'all',
		// what a lead's research reads: a cohort's launch saves its Apollo field here meanwhile
		research: { fields: ['projects_prompt', 'prompt_version', 'email_guidance', 'sender_name'] }
	},
	create: { fields: { exclude: ['scope', 'prompt_version', 'apollo_field_id'] } },
	update: {
		fields: { exclude: ['scope'] },
		// every edit of the prompt is a new version; proposals name the version that made them
		transform: function* (changes) {
			return changes.map((change) =>
				change.changed('projects_prompt')
					? { ...change.set, prompt_version: change.before.prompt_version + 1 }
					: change.set
			);
		}
	}
});
