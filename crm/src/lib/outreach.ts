/**
 * Cold outreach: how a lead's first email is written, a sequence's steps, the per-lead values its `{{variables}}` render
 * with, and the Apollo request and answer shapes `launch_cohort` and `sync_cohort` use
 * (https://docs.apollo.io/reference). Browser-safe: the sequence preview renders with the same helpers.
 */
import { Effect, Option, Schema } from 'effect';
import { instance_id, type AutomationCtx, type Id, type Row } from '@norbital-ai/fuselage';

/** How `research_lead` writes a lead's first email until the workspace's outreach settings say otherwise. */
export const EMAIL_GUIDANCE = [
	'- Write 80 to 150 words in plain, friendly language, to the contact by first name.',
	'- Open with one specific thing the research found about the company.',
	'- Offer the one or two products or services that fit it best, and say what each would do for the contact.',
	'- Ask for one small next step, such as a short call.',
	'- Sign off with the sender’s name and the seller’s company.'
].join('\n');

/** The values a step's `{{variable}}`s are filled with: an empty value shows as `[variable]`. */
type Values = Readonly<Record<string, string>>;
const render = (template: string, values: Values): string =>
	template.replace(/\{\{([a-z_]+)\}\}/g, (_, name: string) => values[name]?.trim() || `[${name}]`);

/** A sequence's steps: days after enrolment, the channel, and the text with its variables. */
export const STEPS_FIELD = {
	kind: 'json',
	shape: {
		kind: 'union',
		by: 'channel',
		many: true,
		arms: {
			email: {
				day_offset: { kind: 'int', min: 0 },
				subject: { kind: 'text', optional: true },
				body: { kind: 'text' }
			},
			call: {
				day_offset: { kind: 'int', min: 0 },
				body: { kind: 'text' }
			}
		}
	}
} as const;
export type Step =
	| {
			readonly day_offset: number;
			readonly channel: 'email';
			readonly subject?: string | null | undefined;
			readonly body: string;
	  }
	| {
			readonly day_offset: number;
			readonly channel: 'call';
			readonly body: string;
	  };
/** The variables a step may use. */
export const VARIABLES = ['first_name', 'company', 'potential_projects', 'sender_name'] as const;

/** The steps in send order. */
const ordered = (steps: readonly Step[]) => [...steps].sort((a, b) => a.day_offset - b.day_offset);

/** A company's kept projects, by rank, as the bullets `{{potential_projects}}` renders. */
export const bullets = (projects: readonly { summary: string; rank: number; status: string }[]) =>
	projects
		.filter((project) => project.status === 'kept')
		.sort((a, b) => a.rank - b.rank)
		.map((project) => `- ${project.summary}`)
		.join('\n');

/** One lead's values: the PIC's first name, the company, its kept projects and the sender. */
export const leadValues = (lead: {
	readonly full_name: string;
	readonly company: string;
	readonly projects: string;
	readonly sender_name: string | null;
}): Values => ({
	first_name: lead.full_name.trim().split(/\s+/)[0] ?? '',
	company: lead.company,
	potential_projects: lead.projects,
	sender_name: lead.sender_name ?? ''
});

/** Each step as one lead receives it. */
export const renderSteps = (steps: readonly Step[], values: Values) =>
	ordered(steps).map((step) =>
		step.channel === 'email'
			? {
					...step,
					subject: step.subject == null ? null : render(step.subject, values),
					body: render(step.body, values)
				}
			: {
					...step,
					body: render(step.body, values)
				}
	);

// ── Apollo ──

const ApolloConfiguration = Schema.Struct({
	email_account_id: Schema.optionalKey(Schema.NullOr(Schema.String))
});
/** The one active Apollo account and its mailbox; `null` when none or several are active (ambiguous routing). */
/** The members a cohort launches or syncs in one run; a larger cohort is refused, never cut short. */
export const COHORT_MEMBERS = 2_000;

export const apolloAccount = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const accounts = (yield* ctx.query.sys_integration({
		name: 'default',
		where: { integration: { eq: 'apollo' }, active: { eq: true } },
		limit: 2,
		omit: ['name', 'owner', 'import_start', 'listen', 'classifier', 'status']
	})).rows;
	const [account] = accounts;
	if (account === undefined || accounts.length > 1) return null;
	return {
		instance: instance_id('apollo', account),
		email_account_id: Option.match(
			Schema.decodeUnknownOption(ApolloConfiguration)(account.configuration),
			{ onNone: () => null, onSome: (configuration) => configuration.email_account_id ?? null }
		)
	};
});

const html = (text: string) =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('\n', '<br>');

/**
 * The sequence's steps as Apollo's `emailer_steps` (Create/Update a Sequence): Apollo's own `{{first_name}}` and
 * `{{company}}`, the sender filled in, and `{{potential_projects}}` as the custom field's placeholder. Apollo waits
 * `wait_time` days after the previous step.
 */
export const apolloSteps = (
	steps: readonly Step[],
	settings: { readonly sender_name: string | null; readonly projects_variable: string }
) => {
	const values: Values = {
		first_name: '{{first_name}}',
		company: '{{company}}',
		potential_projects: settings.projects_variable,
		sender_name: settings.sender_name ?? ''
	};
	let previous = 0;
	return ordered(steps).map((step, index) => {
		const wait_time = step.day_offset - previous;
		previous = step.day_offset;
		const body = render(step.body, values);
		return step.channel === 'call'
			? { position: index + 1, type: 'call', wait_mode: 'day', wait_time, note: body }
			: {
					position: index + 1,
					type: 'auto_email',
					wait_mode: 'day',
					wait_time,
					emailer_touches: [
						{
							type: index === 0 ? 'new_thread' : 'reply_to_thread',
							status: 'approved',
							emailer_template: {
								subject: render(step.subject ?? '', values),
								body_html: html(body)
							}
						}
					]
				};
	});
};

/** Create a Sequence's answer. */
export const ApolloSequence = Schema.Struct({
	emailer_campaign: Schema.Struct({ id: Schema.String })
});
/** Search existing sequences before creating to make retries idempotent. */
export const ApolloSequenceSearch = Schema.Struct({
	emailer_campaigns: Schema.optionalKey(
		Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }))
	)
});
/** Create a Custom Field's answer. */
export const ApolloField = Schema.Struct({
	typed_custom_fields: Schema.NonEmptyArray(Schema.Struct({ id: Schema.String }))
});
/** List existing custom fields before creating to make retries idempotent. */
export const ApolloTypedFields = Schema.Struct({
	typed_custom_fields: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				id: Schema.String,
				name: Schema.optionalKey(Schema.NullOr(Schema.String)),
				label: Schema.optionalKey(Schema.NullOr(Schema.String)),
				modality: Schema.optionalKey(Schema.NullOr(Schema.String))
			})
		)
	)
});
export const findApolloContactField = (
	fields: readonly {
		readonly id: string;
		readonly name?: string | null | undefined;
		readonly label?: string | null | undefined;
		readonly modality?: string | null | undefined;
	}[],
	label: string
): string | null =>
	fields.find(
		(f) =>
			(f.modality == null || f.modality === 'contact') && (f.label === label || f.name === label)
	)?.id ?? null;

export const findApolloSequenceByName = (
	campaigns: readonly { readonly id: string; readonly name?: string | undefined }[],
	name: string
): string | null => campaigns.find((c) => c.name === name)?.id ?? null;

const ApolloContactRow = Schema.Struct({
	id: Schema.String,
	email: Schema.optionalKey(Schema.NullOr(Schema.String))
});
/** Bulk Create Contacts' answer: new contacts and the ones Apollo already had. */
export const ApolloContacts = Schema.Struct({
	created_contacts: Schema.Array(ApolloContactRow),
	existing_contacts: Schema.Array(ApolloContactRow)
});
/** Add Contacts to a Sequence's answer: the contacts Apollo skipped, with why. */
export const ApolloEnrolled = Schema.Struct({
	skipped_contact_ids: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json)))
});
/** Search for Outreach Emails' page of a sequence's messages. */
export const ApolloMessages = Schema.Struct({
	emailer_messages: Schema.Array(
		Schema.Struct({
			id: Schema.optionalKey(Schema.String),
			contact_id: Schema.NullOr(Schema.String),
			completed_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
			campaign_position: Schema.optionalKey(Schema.NullOr(Schema.Number)),
			replied: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
			bounce: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
		})
	),
	pagination: Schema.optionalKey(Schema.Struct({ total_pages: Schema.Number }))
});
export type ApolloMessage = (typeof ApolloMessages.Type)['emailer_messages'][number];

/** Each Apollo contact's progress from its sequence messages: the furthest step sent (completed), a reply, a bounce. */
export const progress = (messages: readonly ApolloMessage[], unsubscribed: ReadonlySet<string>) => {
	const by = new Map<
		string,
		{ step: number; replied: boolean; stopped: 'bounced' | 'unsubscribed' | null }
	>();
	for (const message of messages) {
		if (message.contact_id == null) continue;
		const seen = by.get(message.contact_id) ?? { step: 0, replied: false, stopped: null };
		const sent = message.completed_at != null;
		by.set(message.contact_id, {
			step: sent ? Math.max(seen.step, message.campaign_position ?? 0) : seen.step,
			replied: seen.replied || message.replied === true,
			stopped: message.bounce === true ? 'bounced' : seen.stopped
		});
	}
	for (const id of unsubscribed)
		by.set(id, {
			...(by.get(id) ?? { step: 0, replied: false }),
			stopped: 'unsubscribed'
		});
	return by;
};

type Lead = Pick<
	Row<'contacts'>,
	'id' | 'full_name' | 'email' | 'company_id' | 'is_primary' | 'company_signatory'
>;
/** Which PIC a cohort writes to first: the primary, then one with an email address, then the signatory. */
const preference = (contact: Lead) =>
	(contact.is_primary === true ? 4 : 0) +
	(contact.email === null || contact.email.trim() === '' ? 0 : 2) +
	(contact.company_signatory ? 1 : 0);

/** What adding each company to a cohort does: its preferred PIC joins, unless it is in an active cohort or has none. */
export const planCohortEnrolment = <C extends Pick<Row<'companies'>, 'id'>>(
	companies: readonly C[],
	contacts: readonly Lead[],
	memberships: readonly {
		readonly company: Id<'companies'>;
		readonly cohort: { readonly name: string } | null;
	}[]
) =>
	companies.map((company) => {
		const held = memberships.find((membership) => membership.company === company.id);
		if (held !== undefined)
			return { company, lead: { kind: 'in_cohort' as const, cohort: held.cohort?.name ?? '—' } };
		const [contact] = contacts
			.filter((one) => one.company_id === company.id)
			.sort((a, b) => preference(b) - preference(a));
		return contact === undefined
			? { company, lead: { kind: 'no_contact' as const } }
			: { company, lead: { kind: 'joins' as const, contact } };
	});
