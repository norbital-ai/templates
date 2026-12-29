/**
 * Server-only Apollo account lookup and Effect Schemas for `launch_cohort`, `sync_cohort`, and `research_lead`.
 * Pure step/enrolment/progress logic lives in `src/service/outreach/+service.ts`.
 */
import { Effect, Schema } from 'effect';
import type { AutomationCtx } from '@norbital-ai/fuselage';

/** The one active Apollo account and its mailbox; `null` when none or several are active (ambiguous routing). */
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
		instance: account.id,
		email_account_id: account.configuration.email_account_id ?? null
	};
});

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
