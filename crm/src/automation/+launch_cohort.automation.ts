import { Array as Arr, Effect, Schema } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import {
	apolloAccount,
	ApolloContacts,
	ApolloEnrolled,
	ApolloField,
	ApolloSequence,
	ApolloSequenceSearch,
	ApolloTypedFields
} from '../service/outreach/io.js';
import {
	apolloSteps,
	bullets,
	COHORT_MEMBERS,
	findApolloContactField,
	findApolloSequenceByName
} from '../service/outreach/+service.js';

const BATCH = 100;
const FIELD_LABEL = 'potential_projects';

export default automation({
	description: 'automations.launch_cohort.description',
	input: { cohort: { kind: 'ref', to: 'cohorts' } },
	policies: ['hq_automation'],
	starters: ['sales'],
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
				workspace_settings: ctx.query.workspace_settings({ name: 'default', limit: 1 })
			},
			{ concurrency: 'unbounded' }
		);
		const cohort = read.cohorts.rows[0];
		const settings = read.workspace_settings.rows[0];
		if (cohort === undefined || cohort.sequence === null)
			return yield* ctx.refuse('errors.record_unavailable');
		if (cohort.status === 'done') return yield* ctx.refuse('errors.cohort_done');
		if (settings === undefined) return yield* ctx.refuse('errors.outreach_settings_missing');
		if (read.cohort_members.next !== null)
			return yield* ctx.refuse('errors.cohort_too_large', { values: { max: COHORT_MEMBERS } });
		const members = read.cohort_members.rows.flatMap(({ contact, company, ...member }) =>
			contact === null || company === null ? [] : [{ ...member, contact, company }]
		);
		if (members.length === 0) return yield* ctx.refuse('errors.cohort_empty');

		const companyIds = [...new Set(members.map((member) => member.company.id))];
		const kept: {
			readonly company: (typeof members)[number]['company']['id'];
			readonly summary: string;
			readonly rank: number;
			readonly status: string;
		}[] = [];
		yield* ctx.query.potential_projects(
			{
				name: 'row',
				where: { company: { in: companyIds }, status: { eq: 'kept' } },
				limit: 500
			},
			function* (rows) {
				kept.push(...rows);
			}
		);

		let field = settings.apollo_field_id ?? null;
		if (field === null) {
			const existing = yield* ctx
				.request(apollo.instance, {
					method: 'GET',
					path: '/api/v1/typed_custom_fields',
					output: { kind: 'json' }
				})
				.pipe(
					Effect.flatMap(Schema.decodeUnknownEffect(ApolloTypedFields)),
					Effect.map((answer) =>
						findApolloContactField(answer.typed_custom_fields ?? [], FIELD_LABEL)
					),
					Effect.catchTags({
						FacilityFailure: () => Effect.succeed(null),
						Unavailable: () => Effect.succeed(null),
						SchemaError: () => Effect.succeed(null)
					})
				);
			if (existing !== null) {
				field = existing;
			} else {
				const created = yield* ctx
					.request(apollo.instance, {
						method: 'POST',
						path: '/api/v1/fields',
						body: { label: FIELD_LABEL, modality: 'contact', type: 'textarea' },
						output: { kind: 'json' }
					})
					.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloField)));
				field = created.typed_custom_fields[0].id;
			}
			yield* ctx.update.workspace_settings([
				{
					target: { id: settings.id, revision: settings.revision },
					set: { apollo_field_id: field }
				}
			]);
		}

		let sequence = cohort.apollo_sequence_id ?? null;
		if (cohort.status === 'draft') {
			const emailer_steps = apolloSteps(cohort.sequence.steps, {
				sender_name: settings.sender_name ?? null,
				projects_variable: settings.apollo_projects_variable
			});
			if (sequence === null) {
				const existingSequence = yield* ctx
					.request(apollo.instance, {
						method: 'POST',
						path: '/api/v1/emailer_campaigns/search',
						body: { q_name: cohort.name, per_page: 25 },
						output: { kind: 'json' }
					})
					.pipe(
						Effect.flatMap(Schema.decodeUnknownEffect(ApolloSequenceSearch)),
						Effect.map((answer) =>
							findApolloSequenceByName(answer.emailer_campaigns ?? [], cohort.name)
						),
						Effect.catchTags({
							FacilityFailure: () => Effect.succeed(null),
							Unavailable: () => Effect.succeed(null),
							SchemaError: () => Effect.succeed(null)
						})
					);
				if (existingSequence !== null) {
					sequence = existingSequence;
					yield* ctx.request(apollo.instance, {
						method: 'PUT',
						path: `/api/v1/sequences/${encodeURIComponent(sequence)}`,
						body: { active: true, emailer_steps },
						output: { kind: 'json' }
					});
				} else {
					const created = yield* ctx
						.request(apollo.instance, {
							method: 'POST',
							path: '/api/v1/sequences',
							body: { name: cohort.name, active: true, emailer_steps },
							output: { kind: 'json' }
						})
						.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ApolloSequence)));
					sequence = created.emailer_campaign.id;
				}
				yield* ctx.update.cohorts([
					{
						target: { id: cohort.id, revision: cohort.revision },
						set: { apollo_sequence_id: sequence }
					}
				]);
			} else {
				yield* ctx.request(apollo.instance, {
					method: 'PUT',
					path: `/api/v1/sequences/${encodeURIComponent(sequence)}`,
					body: { active: true, emailer_steps },
					output: { kind: 'json' }
				});
			}
		}
		if (sequence === null) return yield* ctx.refuse('errors.cohort_not_launched');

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
		const launching = now !== undefined && cohort.status === 'draft' ? now : null;
		if (linked.length > 0 || launching !== null)
			yield* ctx.transaction([
				...(linked.length === 0
					? []
					: [
							ctx.update.cohort_members(
								linked.map(({ member, projects, id }) => ({
									target: { id: member.id, revision: member.revision },
									set: {
										apollo_contact_id: id,
										projects_sent: projects || null,
										...(member.enrolled_on == null && !skipped.has(id)
											? { enrolled_on: ctx.today }
											: {})
									}
								}))
							)
						]),
				...(launching === null
					? []
					: [
							ctx.update.cohorts([
								{
									target: { id: cohort.id, revision: launching.revision },
									set: { status: 'launched' }
								}
							])
						])
			]);
		const enrolled = enrolling.filter(({ id }) => !skipped.has(id)).length;
		yield* ctx.progress({
			text: `${enrolled} leads enrolled, ${skipped.size} skipped by Apollo, ${members.length - linked.length} without an email`
		});
	}
});
