import { Effect } from 'effect';
import { type EffectCtx, type Id, model } from '@norbital-ai/fuselage';

const VOICE_FIELDS = [
	'voice_embedding',
	'voice_consent_at',
	'voice_enrolled_at',
	'voice_samples',
	'voice_last_match_at'
] as const;

const replayMessages = (contacts: readonly Id<'contacts'>[], ctx: Pick<EffectCtx, 'schedule'>) =>
	contacts.length === 0
		? Effect.void
		: ctx.schedule('replay_message_routes', { contacts: [...new Set(contacts)] });

const replayCalendar = (emails: readonly (string | null)[], ctx: Pick<EffectCtx, 'schedule'>) => {
	const attending = [...new Set(emails.flatMap((email) => (email == null ? [] : [email])))];
	return attending.length === 0
		? Effect.void
		: ctx.schedule('replay_calendar_activities', { emails: attending });
};

/**
 * A PIC (person in charge) at a company: matched on inbound messages by computed handle keys.
 * At most one contact per company may hold `company_signatory` (enforced natively).
 */
export default model('contacts', {
	description: 'models.contacts.description',
	icon: 'lucide:user-round',
	record_label: 'record.full_name',
	fields: {
		full_name: { kind: 'text' },
		job_title: { kind: 'text', optional: true },
		email: { kind: 'text', optional: true },
		phone: { kind: 'text', optional: true },
		telegram: { kind: 'text', optional: true },
		slack: { kind: 'text', optional: true },
		discord: { kind: 'text', optional: true },
		company_id: { kind: 'ref', to: 'companies', inverse: 'contacts', optional: true },
		is_primary: { kind: 'bool', optional: true },
		company_signatory: { kind: 'bool', default: false },
		seniority: { kind: 'enum', values: ['owner', 'manager', 'staff'], optional: true },
		angle: { kind: 'text', format: 'markdown', optional: true },
		notes: { kind: 'text', optional: true },
		voice_embedding: { kind: 'vector', dim: 512, metric: 'cosine', optional: true },
		voice_consent_at: { kind: 'instant', optional: true },
		voice_enrolled_at: { kind: 'instant', optional: true },
		voice_samples: { kind: 'int', min: 0, default: 0 },
		voice_last_match_at: { kind: 'instant', optional: true },
		email_key: { kind: 'text', computed: 'lower(email)' },
		phone_key: { kind: 'text', computed: "regex_replace(phone, r'\\D', '')" },
		telegram_key: {
			kind: 'text',
			computed: "lower(regex_replace(trim(telegram), '^@?', '@'))"
		},
		slack_key: {
			kind: 'text',
			computed: "lower(regex_replace(trim(slack), '^(slack:)?@?', 'slack:'))"
		},
		discord_key: {
			kind: 'text',
			computed: "lower(regex_replace(trim(discord), '^(discord:)?@?', 'discord:'))"
		}
	},
	constraints: {
		one_contact_per_email: { unique: ['email_key'] },
		one_signatory_per_company: {
			unique: ['company_id'],
			where: { company_signatory: { eq: true } },
			message: 'errors.signatory_taken'
		},
		signatory_needs_customer: {
			check: {
				or: [{ company_signatory: { eq: false } }, { company_id: { is_null: false } }]
			},
			message: 'errors.signatory_needs_customer'
		}
	},
	indexes: {
		by_email_key: { on: ['email_key'] },
		by_phone_key: { on: ['phone_key'] },
		by_telegram_key: { on: ['telegram_key'] },
		by_slack_key: { on: ['slack_key'] },
		by_discord_key: { on: ['discord_key'] },
		find: { text: ['full_name', 'email', 'phone', 'company_id'] }
	},
	queries: {
		default: {
			fields: 'all',
			company_id: { fields: ['name', 'uen'], cohort_memberships: { fields: ['active'] } }
		},
		// who a contact is, whose and how to reach them: no voice profile
		card: {
			fields: [
				'full_name',
				'job_title',
				'email',
				'phone',
				'company_id',
				'is_primary',
				'company_signatory'
			]
		},
		// whom a message, an appointment or an import is matched to, by handle
		handles: {
			fields: [
				'full_name',
				'company_id',
				'email_key',
				'phone_key',
				'telegram_key',
				'slack_key',
				'discord_key'
			]
		},
		// the voice profile a recording's speakers are compared with
		voice: {
			fields: [
				'full_name',
				'company_id',
				'voice_embedding',
				'voice_consent_at',
				'voice_enrolled_at',
				'voice_samples'
			]
		},
		// the contact without its voice profile, which is biometric and read only under the Sales policy
		crm: {
			fields: { exclude: VOICE_FIELDS },
			company_id: { fields: ['name', 'uen'] }
		}
	},
	create: {
		fields: { exclude: VOICE_FIELDS },
		effect: function* (changes, ctx) {
			yield* replayMessages(
				changes.map(({ after }) => after.id),
				ctx
			);
			yield* replayCalendar(
				changes.map(({ after }) => after.email),
				ctx
			);
		}
	},
	update: {
		fields: 'all',
		effect: function* (changes, ctx) {
			yield* replayMessages(
				changes.flatMap((change) =>
					change.changed('phone', 'email', 'telegram', 'slack', 'discord', 'company_id')
						? [change.after.id]
						: []
				),
				ctx
			);
			yield* replayCalendar(
				changes.flatMap((change) =>
					change.changed('email', 'company_id') ? [change.before.email, change.after.email] : []
				),
				ctx
			);
		}
	}
});
