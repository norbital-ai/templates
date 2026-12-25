import { Array as Arr, Effect, Schema } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import {
	apolloAccount,
	ApolloContacts,
	ApolloEnrolled,
	ApolloField,
	ApolloSequence,
	apolloSteps,
	bullets,
	COHORT_MEMBERS
} from '../lib/outreach.js';

/** Apollo's bulk contact endpoints take at most 100 contacts a call. */
const BATCH = 100;

/**
 * Sends a cohort its sequence through Apollo (https://docs.apollo.io/reference). While the cohort is a draft, its
 * sequence's steps are pushed to its Apollo sequence (created, and its id stored, when the cohort names none), so
 * The workspace is the only place a template is authored. Every member's PIC becomes (or joins) an Apollo contact whose
 * `potential_projects` custom field holds the bullets of their company's kept projects, and is added to the sequence,
 * sending from the account's mailbox. A cohort already launched only enrols members added since. Started by a person;
 * Norbius asks first.
 */
export default automation({
	description: 'automations.launch_cohort.description',
	input: { cohort: { kind: 'ref', to: 'cohorts' } },
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	agent: 'confirm',
	run: function* (input, ctx) {
		const apollo = yield* apolloAccount(ctx);
		if (apollo === null) return yield* ctx.refuse('errors.apollo_account');
		const mailbox = apollo.email_account_id;
		if (mailbox === null) return yield* ctx.refuse('errors.apollo_mailbox');
		const read = yield* Effect.all(
			{
				cohorts: ctx.query.cohorts({
					name: 'default',
					where: { id: { eq: input.cohort } },
					limit: 1
				}),
				cohort_members: ctx.query.cohort_members({
					name: 'default',
					where: { cohort: { eq: input.cohort } },
					limit: COHORT_MEMBERS,
					omit: ['cohort', 'projects_sent']
				}),
				outreach_settings: ctx.query.outreach_settings({
					name: 'default',
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const cohort = read.cohorts.rows[0];
		const settings = read.outreach_settings.rows[0];
		if (cohort === undefined || cohort.sequence === null)
			return yield* ctx.refuse('errors.record_unavailable');
		if (cohort.status === 'done') return yield* ctx.refuse('errors.cohort_done');
		if (settings === undefined) return yield* ctx.refuse('errors.outreach_settings_missing');
		if (read.cohort_members.next !== null)
			return yield* ctx.refuse('errors.cohort_too_large', { values: { max: COHORT_MEMBERS } });
		// a member whose PIC or company the run cannot read is left out
		const members = read.cohort_members.rows.flatMap(({ contact, company, ...member }) =>
			contact === null || company === null ? [] : [{ ...member, contact, company }]
		);
		if (members.length === 0) return yield* ctx.refuse('errors.cohort_empty');
		const keptRead = yield* ctx.query.potential_projects({
			name: 'row',
			where: {
				company: { in: [...new Set(members.map((member) => member.company.id))] },
				status: { eq: 'kept' }
			},
			limit: 10_000
		});
		if (keptRead.next !== null)
			return yield* ctx.refuse('errors.cohort_too_large', { values: { max: COHORT_MEMBERS } });
		const kept = keptRead.rows;

		// the custom field the step bodies reference, created once; each id is stored at once, so a rerun reuses it
		let field = settings.apollo_field_id ?? null;
		if (field === null) {
			const created = yield* ctx
				.request(apollo.instance, {
					method: 'POST',
					path: '/api/v1/fields',
					body: { label: 'potential_projects', modality: 'contact', type: 'textarea' },
					output: { kind: 'json' }
				})
				.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloField)));
			field = created.typed_custom_fields[0].id;
			yield* ctx.update.outreach_settings([
				{
					target: { id: settings.id, revision: settings.revision },
					set: { apollo_field_id: field }
				}
			]);
		}

		// a draft's steps go to Apollo: the cohort's sequence is created (and named on the cohort) or replaced
		let sequence = cohort.apollo_sequence_id ?? null;
		if (cohort.status === 'draft') {
			const emailer_steps = apolloSteps(cohort.sequence.steps, {
				sender_name: settings.sender_name ?? null,
				projects_variable: settings.apollo_projects_variable
			});
			if (sequence === null) {
				const created = yield* ctx
					.request(apollo.instance, {
						method: 'POST',
						path: '/api/v1/sequences',
						body: { name: cohort.name, active: true, emailer_steps },
						output: { kind: 'json' }
					})
					.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloSequence)));
				sequence = created.emailer_campaign.id;
				yield* ctx.update.cohorts([
					{
						target: { id: cohort.id, revision: cohort.revision },
						set: { apollo_sequence_id: sequence }
					}
				]);
			} else
				yield* ctx.request(apollo.instance, {
					method: 'PUT',
					path: `/api/v1/sequences/${encodeURIComponent(sequence)}`,
					body: { active: true, emailer_steps },
					output: { kind: 'json' }
				});
		}
		if (sequence === null) return yield* ctx.refuse('errors.cohort_not_launched');

		// each PIC as an Apollo contact (an existing one is matched by Apollo's dedupe, by email), then its bullets
		const sent = members.map((member) => ({
			member,
			projects: bullets(kept.filter((project) => project.company === member.company.id))
		}));
		const apolloIds = new Map<string, string>();
		for (const batch of Arr.chunksOf(
			sent.filter(({ member }) => member.apollo_contact_id == null && member.contact.email != null),
			BATCH
		)) {
			const answer = yield* ctx
				.request(apollo.instance, {
					method: 'POST',
					path: '/api/v1/contacts/bulk_create',
					body: {
						run_dedupe: true,
						contacts: batch.map(({ member }) => {
							const [first_name = '', ...rest] = member.contact.full_name.trim().split(/\s+/);
							return {
								first_name,
								last_name: rest.join(' '),
								email: member.contact.email,
								organization_name: member.company.name
							};
						})
					},
					output: { kind: 'json' }
				})
				.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloContacts)));
			for (const contact of [...answer.created_contacts, ...answer.existing_contacts])
				if (contact.email != null) apolloIds.set(contact.email.toLowerCase(), contact.id);
		}
		const linked = sent.flatMap(({ member, projects }) => {
			const id =
				member.apollo_contact_id ?? apolloIds.get(member.contact.email?.toLowerCase() ?? '');
			return id === undefined ? [] : [{ member, projects, id }];
		});
		const fieldId = field;
		for (const batch of Arr.chunksOf(linked, BATCH))
			yield* ctx.request(apollo.instance, {
				method: 'POST',
				path: '/api/v1/contacts/bulk_update',
				body: {
					contact_attributes: batch.map(({ id, projects }) => ({
						id,
						typed_custom_fields: { [fieldId]: projects }
					}))
				},
				output: { kind: 'json' }
			});

		// enrol the ones not yet enrolled; Apollo names the contacts it skipped (in another sequence, no email…)
		const enrolling = linked.filter(({ member }) => member.enrolled_on == null);
		const skipped = new Set<string>();
		for (const batch of Arr.chunksOf(enrolling, BATCH)) {
			const answer = yield* ctx
				.request(apollo.instance, {
					method: 'POST',
					path: `/api/v1/emailer_campaigns/${encodeURIComponent(sequence)}/add_contact_ids`,
					body: {
						emailer_campaign_id: sequence,
						contact_ids: batch.map(({ id }) => id),
						send_email_from_email_account_id: mailbox
					},
					output: { kind: 'json' }
				})
				.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloEnrolled)));
			for (const id of Object.keys(answer.skipped_contact_ids ?? {})) skipped.add(id);
		}
		const now = (yield* ctx.query.cohorts({
			name: 'row',
			where: { id: { eq: cohort.id } },
			limit: 1
		})).rows[0];
		yield* ctx.transaction([
			ctx.update.cohort_members(
				linked.map(({ member, projects, id }) => ({
					target: { id: member.id, revision: member.revision },
					set: {
						apollo_contact_id: id,
						projects_sent: projects || null,
						...(member.enrolled_on == null && !skipped.has(id) ? { enrolled_on: ctx.today } : {})
					}
				}))
			),
			...(now === undefined || cohort.status !== 'draft'
				? []
				: [
						ctx.update.cohorts([
							{ target: { id: cohort.id, revision: now.revision }, set: { status: 'launched' } }
						])
					])
		]);
		const enrolled = enrolling.filter(({ id }) => !skipped.has(id)).length;
		yield* ctx.progress({
			text: `${enrolled} leads enrolled, ${skipped.size} skipped by Apollo, ${members.length - linked.length} without an email`
		});
	}
});
