/**
 * Cold outreach through a fake Apollo: research proposes potential projects through the runtime prompt, a sequence
 * renders per lead, launching enrols a cohort idempotently and sets each lead's projects on its Apollo contact,
 * the sync pages past Apollo's 10-page window cap, and a lead is in at most one active cohort.
 */
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import type { Json } from '@norbital-ai/fuselage/engine';
import { committed, JobResult, TestWorkspace, type Caller } from '@norbital-ai/fuselage-cli/test';
import {
	apolloSteps,
	bullets,
	EMAIL_GUIDANCE,
	leadValues,
	planCohortEnrolment,
	renderSteps
} from '../src/lib/outreach.js';
import { answeringModel } from './model.js';
import {
	idOf,
	member,
	nativeId,
	runRows,
	webSearch,
	sharedWorkspace,
	recordAt
} from './workspace.js';

const FINDINGS = {
	findings: 'Runs a port terminal [1].',
	use_cases: [],
	angle: '',
	sources: [{ url: 'https://harbour.test', title: 'Harbour' }]
};
const PROMPT = 'Propose apps for this logistics lead (test prompt v1).';
const STEPS = [
	{ day_offset: 3, channel: 'call', body: 'Call {{first_name}} about {{company}}.' },
	{
		day_offset: 0,
		channel: 'email',
		subject: 'Ideas for {{company}}',
		body: 'Hi {{first_name}},\n\n{{potential_projects}}\n\n{{sender_name}}'
	}
] as const;

const ApolloOp = Schema.Struct({
	method: Schema.String,
	path: Schema.String,
	query: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
	body: Schema.optionalKey(Schema.Json)
});
type ApolloOp = typeof ApolloOp.Type;
const BulkUpdate = Schema.Struct({
	contact_attributes: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			typed_custom_fields: Schema.Record(Schema.String, Schema.String)
		})
	)
});
const Enrol = Schema.Struct({
	contact_ids: Schema.Array(Schema.String),
	send_email_from_email_account_id: Schema.String
});
const BulkCreate = Schema.Struct({
	contacts: Schema.Array(Schema.Struct({ email: Schema.String }))
});
const SequenceBody = Schema.Struct({
	emailer_steps: Schema.Array(Schema.Struct({ type: Schema.String, wait_time: Schema.Number }))
});

/** A scripted Apollo: answers each endpoint launch and sync call, recording every request. */
const fakeApollo = (
	options: {
		readonly messages?: readonly Json[];
		readonly existingFields?: readonly { id: string; name: string; modality: string }[];
		readonly existingSequences?: readonly { id: string; name: string }[];
		readonly pagedMessages?: (op: ApolloOp) => Json;
	} = {}
) => {
	const ops: ApolloOp[] = [];
	const messages = options.messages ?? [];
	const answer = (_instance: string, raw: Json) =>
		Effect.gen(function* () {
			const op = Schema.decodeUnknownSync(ApolloOp)(raw);
			ops.push(op);
			const ok = (body: Json) => ({ status: 200, body });
			if (op.path === '/api/v1/typed_custom_fields')
				return ok({ typed_custom_fields: [...(options.existingFields ?? [])] });
			if (op.path === '/api/v1/fields') return ok({ typed_custom_fields: [{ id: 'field-1' }] });
			if (op.path === '/api/v1/emailer_campaigns/search')
				return ok({ emailer_campaigns: [...(options.existingSequences ?? [])] });
			if (op.path === '/api/v1/sequences') return ok({ emailer_campaign: { id: 'seq-1' } });
			if (op.path === '/api/v1/contacts/bulk_create') {
				const { contacts } = Schema.decodeUnknownSync(BulkCreate)(op.body);
				return ok({
					created_contacts: contacts.map((c) => ({ id: `apollo:${c.email}`, email: c.email })),
					existing_contacts: []
				});
			}
			if (op.path.endsWith('/add_contact_ids')) return ok({ skipped_contact_ids: {} });
			if (op.path === '/api/v1/emailer_messages/search') {
				if (options.pagedMessages !== undefined) return ok(options.pagedMessages(op));
				return ok({
					emailer_messages:
						op.query?.['emailer_message_stats[]'] === 'unsubscribed'
							? messages.filter((m) => m !== null && typeof m === 'object' && 'unsubscribed' in m)
							: [...messages],
					pagination: { total_pages: 1 }
				});
			}
			return ok({ organization: null, person: null, contacts: [] });
		});
	return { ops, answer };
};

const cohortOf = Effect.fnUntraced(function* (
	admin: Caller,
	name: string,
	sequence: Id<'sequences'>,
	contacts: readonly Id<'contacts'>[]
) {
	const created = yield* admin.create.cohorts([{ name, sequence }]);
	const cohort = committed(created).of('cohorts').id;
	if (contacts.length > 0)
		yield* admin.create.cohort_members(contacts.map((contact) => ({ cohort, contact })));
	return cohort;
});

const membersOf = (admin: Caller, cohort: Id<'cohorts'>) =>
	Effect.map(
		admin.query.cohort_members({ name: 'default', where: { cohort: { eq: cohort } } }),
		(answer) =>
			Object.fromEntries(
				answer.rows.map((row) => [
					Schema.decodeUnknownSync(Schema.Struct({ full_name: Schema.String }))(row['contact'])
						.full_name,
					row
				])
			)
	);

describe('a sequence renders per lead', () => {
	it('bullets only the kept projects, by rank', () => {
		expect(
			bullets([
				{ summary: 'B', rank: 2, status: 'kept' },
				{ summary: 'A', rank: 1, status: 'kept' },
				{ summary: 'X', rank: 0, status: 'discarded' }
			])
		).toBe('- A\n- B');
	});
	it('fills each lead’s values, in send order', () => {
		const [email, call] = renderSteps(
			STEPS,
			leadValues({ full_name: 'Ana Lim', company: 'Harbour', projects: '- A', sender_name: 'Wen' })
		);
		expect(email).toMatchObject({ subject: 'Ideas for Harbour', body: 'Hi Ana,\n\n- A\n\nWen' });
		expect(call?.body).toBe('Call Ana about Harbour.');
	});
	it('pushes Apollo’s own placeholders, waits relative to the previous step', () => {
		const steps = apolloSteps(STEPS, {
			sender_name: 'Wen',
			projects_variable: '{{potential_projects}}'
		});
		expect(steps.map((step) => [step.type, step.wait_time])).toEqual([
			['auto_email', 0],
			['call', 3]
		]);
		expect(JSON.stringify(steps[0])).toContain('Hi {{first_name}},<br><br>{{potential_projects}}');
	});
});

describe('adding companies to a cohort', () => {
	it('enrols the preferred PIC and leaves out companies in a cohort or without one', () => {
		const harbour = nativeId('companies', '019b76da-0001-7000-8000-000000000001');
		const quay = nativeId('companies', '019b76da-0002-7000-8000-000000000002');
		const pier = nativeId('companies', '019b76da-0003-7000-8000-000000000003');
		const pic = (
			id: string,
			company_id: typeof harbour,
			over: { readonly email?: string; readonly is_primary?: boolean }
		) => ({
			id: nativeId('contacts', id),
			full_name: id,
			email: over.email ?? null,
			company_id,
			is_primary: over.is_primary ?? null,
			company_signatory: false
		});
		const emailed = pic('019b76da-0011-7000-8000-000000000011', harbour, {
			email: 'sec@harbour.test'
		});
		const primary = pic('019b76da-0012-7000-8000-000000000012', harbour, { is_primary: true });
		const enrolled = pic('019b76da-0013-7000-8000-000000000013', quay, { is_primary: true });
		const companies = [{ id: harbour }, { id: quay }, { id: pier }];
		expect(
			planCohortEnrolment(
				companies,
				[emailed, primary, enrolled],
				[{ company: quay, cohort: { name: 'Q4 Outreach' } }]
			)
		).toEqual([
			{ company: { id: harbour }, lead: { kind: 'joins', contact: primary } },
			{ company: { id: quay }, lead: { kind: 'in_cohort', cohort: 'Q4 Outreach' } },
			{ company: { id: pier }, lead: { kind: 'no_contact' } }
		]);
	});
});

let answerPrompt: (prompt: string) => Json | null = () => null;
const model = answeringModel((prompt) => answerPrompt(prompt));

layer(sharedWorkspace({ ports: model.ports, host: webSearch }), { excludeTestServices: true })(
	'outreach',
	(it) => {
		const upsertSettings = Effect.fnUntraced(function* (set: {
			projects_prompt?: string | null;
			email_guidance?: string;
			sender_name?: string | null;
			apollo_field_id?: string | null;
		}) {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const existing = (yield* admin.query.workspace_settings({ name: 'default', limit: 1 }))
				.rows[0];
			if (existing === undefined) {
				const created = yield* admin.create.workspace_settings([set]);
				return committed(created).of('workspace_settings').id;
			}
			yield* admin.update.workspace_settings([
				{ target: yield* t.target('workspace_settings', existing.id), set }
			]);
			return existing.id;
		});

		const makePair = Effect.fnUntraced(function* (tag: string) {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const created = yield* admin.transaction([
				admin.create.sequences([{ name: `Cold ${tag}`, steps: [...STEPS] }]),
				admin.create.companies([
					{
						name: `Harbour ${tag}`,
						domain: `harbour-${tag}.test`,
						contacts: [
							{
								full_name: `Ana ${tag}`,
								email: `ana@${tag}.test`,
								job_title: 'Director',
								phone: '1'
							}
						]
					},
					{
						name: `Quay ${tag}`,
						domain: `quay-${tag}.test`,
						contacts: [
							{
								full_name: `Ben ${tag}`,
								email: `ben@${tag}.test`,
								job_title: 'Owner',
								phone: '2'
							}
						]
					}
				])
			]);
			if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
			const comps = created.records.filter((record) => record.model === 'companies');
			const harbour = recordAt(comps, 0).id;
			const quay = recordAt(comps, 1).id;
			const sequence = committed(created).of('sequences').id;
			const [ana, ben] = (yield* admin.query.contacts({
				name: 'crm',
				where: { company_id: { in: [harbour, quay] } },
				order_by: { email: 'asc' }
			})).rows.map((row) => Schema.decodeUnknownSync(idOf('contacts'))(row.id));
			if (ana === undefined || ben === undefined) throw new Error('Missing fixture PICs');
			yield* admin.create.potential_projects([
				{ company: harbour, summary: 'Berth booking board', rank: 2, status: 'kept' },
				{ company: harbour, summary: 'Crane maintenance log', rank: 1, status: 'kept' },
				{ company: harbour, summary: 'Discarded idea', rank: 3, status: 'discarded' },
				{ company: quay, summary: 'Driver dispatch board', rank: 1, status: 'kept' }
			]);
			return { harbour, quay, sequence, ana, ben };
		});

		it.effect(
			'a new lead’s first email follows the workspace’s guidance, or the default before any is saved',
			() =>
				Effect.gen(function* () {
					model.prompts.length = 0;
					answerPrompt = () => ({
						...FINDINGS,
						outreach: { subject: 'An idea for the terminal', body: 'Hi Ana, …' }
					});
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					const c1 = committed(yield* admin.create.companies([{ name: 'Guidance Default Co' }])).of(
						'companies'
					).id;
					yield* t.run_due();
					expect(model.prompts.at(-1)).toContain(EMAIL_GUIDANCE);

					yield* upsertSettings({
						projects_prompt: PROMPT,
						email_guidance: 'Three sentences, offer a site visit.'
					});
					const c2 = committed(yield* admin.create.companies([{ name: 'Guidance Custom Co' }])).of(
						'companies'
					).id;
					yield* t.run_due();
					expect(model.prompts.at(-1)).toContain('Three sentences, offer a site visit.');
					expect(model.prompts.at(-1)).not.toContain(EMAIL_GUIDANCE);

					expect(
						(yield* admin.query.tasks({
							name: 'default',
							where: { company: { in: [c1, c2] } },
							order_by: { created_at: 'asc' }
						})).rows.map((task) => [task['subject'], task['detail']])
					).toEqual([
						['Send outreach: An idea for the terminal', 'Hi Ana, …'],
						['Send outreach: An idea for the terminal', 'Hi Ana, …']
					]);
				})
		);

		it.effect('research proposes potential projects through the runtime prompt', () =>
			Effect.gen(function* () {
				model.prompts.length = 0;
				let version = 1;
				answerPrompt = (prompt) =>
					prompt.includes('test prompt')
						? {
								...FINDINGS,
								projects: [`Idea one v${version}`, `Idea two v${version}`, `Idea three v${version}`]
							}
						: null;
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* upsertSettings({ projects_prompt: PROMPT });
				const company = committed(
					yield* admin.create.companies([{ name: 'Harbour Proposals' }])
				).of('companies').id;
				yield* t.run_due();
				const projects = () =>
					Effect.map(
						admin.query.potential_projects({
							name: 'row',
							where: { company: { eq: company } },
							order_by: { rank: 'asc' }
						}),
						(answer) => answer.rows
					);
				const first = yield* projects();
				expect(first.map((row) => [row['summary'], row['status']])).toEqual([
					['Idea one v1', 'proposed'],
					['Idea two v1', 'proposed'],
					['Idea three v1', 'proposed']
				]);
				expect(model.prompts.some((prompt) => prompt.includes(PROMPT))).toBe(true);

				const kept = Schema.decodeUnknownSync(idOf('potential_projects'))(first[0]?.id);
				yield* admin.update.potential_projects([
					{ target: yield* t.target('potential_projects', kept), set: { status: 'kept' } }
				]);
				yield* upsertSettings({ projects_prompt: `${PROMPT} Edited.` });
				version = 2;
				yield* admin.run('research_lead', { company, force: true }, JobResult);
				yield* t.run_due();
				expect((yield* projects()).map((p) => [p['summary'], p['status']])).toEqual([
					['Idea one v1', 'kept'],
					['Idea one v2', 'proposed'],
					['Idea two v2', 'proposed'],
					['Idea three v2', 'proposed']
				]);
			})
		);

		it.effect(
			'launching pushes the steps, sets each lead’s projects on Apollo and enrols them',
			() =>
				Effect.gen(function* () {
					answerPrompt = () => null;
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* upsertSettings({
						projects_prompt: PROMPT,
						sender_name: 'Wen',
						apollo_field_id: null
					});
					yield* admin.create.sys_integration([
						{
							integration: 'apollo',
							name: 'Apollo',
							configuration: { email_account_id: 'mailbox-1' }
						}
					]);
					const apollo = fakeApollo();
					t.fakes.links.answer = apollo.answer;
					const { harbour, sequence, ana, ben } = yield* makePair('launch');
					const cohort = yield* cohortOf(admin, 'November', sequence, [ana, ben]);

					expect(
						(yield* admin.query.companies({ name: 'default', where: { id: { eq: harbour } } })).rows
					).toEqual([
						expect.objectContaining({
							cohort_memberships: [
								expect.objectContaining({
									cohort: expect.objectContaining({ name: 'November' }),
									contact: expect.objectContaining({ full_name: 'Ana launch' })
								})
							]
						})
					]);

					yield* t.run_due();
					yield* admin.run('launch_cohort', { cohort }, JobResult);
					yield* t.run_due();
					expect((yield* runRows(t, 'launch_cohort')).at(-1)?.state).toBe('succeeded');

					const pushed = Schema.decodeUnknownSync(SequenceBody)(
						apollo.ops.find((op) => op.path === '/api/v1/sequences')?.body
					);
					expect(pushed.emailer_steps.map((step) => step.type)).toEqual(['auto_email', 'call']);
					expect(apollo.ops.some((op) => op.path === '/api/v1/fields')).toBe(true);
					const updated = Schema.decodeUnknownSync(BulkUpdate)(
						apollo.ops.find((op) => op.path === '/api/v1/contacts/bulk_update')?.body
					);
					expect(
						Object.fromEntries(
							updated.contact_attributes.map((c) => [c.id, c.typed_custom_fields['field-1']])
						)
					).toEqual({
						'apollo:ana@launch.test': '- Crane maintenance log\n- Berth booking board',
						'apollo:ben@launch.test': '- Driver dispatch board'
					});
					const enrol = apollo.ops.find(
						(op) => op.path === '/api/v1/emailer_campaigns/seq-1/add_contact_ids'
					);
					const enrolled = Schema.decodeUnknownSync(Enrol)(enrol?.body);
					expect([...enrolled.contact_ids].sort()).toEqual([
						'apollo:ana@launch.test',
						'apollo:ben@launch.test'
					]);
					expect(enrolled.send_email_from_email_account_id).toBe('mailbox-1');

					const rows = yield* membersOf(admin, cohort);
					expect(rows['Ana launch']).toMatchObject({
						apollo_contact_id: 'apollo:ana@launch.test',
						projects_sent: '- Crane maintenance log\n- Berth booking board'
					});
					expect(rows['Ben launch']?.['enrolled_on']).not.toBeNull();
					expect(
						(yield* admin.query.cohorts({ name: 'row', where: { id: { eq: cohort } } })).rows[0]
					).toMatchObject({ status: 'launched', apollo_sequence_id: 'seq-1', member_count: 2 });
				})
		);

		it.effect(
			'reuses an existing Apollo custom field and sequence on retry without creating duplicates',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* upsertSettings({ apollo_field_id: null });
					const { sequence, ana } = yield* makePair('idempotent');
					const cohort = yield* cohortOf(admin, 'Idempotent Wave', sequence, [ana]);
					const apollo = fakeApollo({
						existingFields: [
							{ id: 'field-existing', name: 'potential_projects', modality: 'contact' }
						],
						existingSequences: [{ id: 'seq-existing', name: 'Idempotent Wave' }]
					});
					t.fakes.links.answer = apollo.answer;
					yield* admin.run('launch_cohort', { cohort }, JobResult);
					yield* t.run_due();

					expect(apollo.ops.some((op) => op.path === '/api/v1/fields')).toBe(false);
					expect(apollo.ops.some((op) => op.path === '/api/v1/sequences')).toBe(false);
					expect(
						apollo.ops.some(
							(op) => op.path === '/api/v1/emailer_campaigns/seq-existing/add_contact_ids'
						)
					).toBe(true);
					const updated = Schema.decodeUnknownSync(BulkUpdate)(
						apollo.ops.find((op) => op.path === '/api/v1/contacts/bulk_update')?.body
					);
					expect(updated.contact_attributes[0]?.typed_custom_fields['field-existing']).toContain(
						'Crane maintenance log'
					);
				})
		);

		it.effect('the sync brings back each lead’s step, reply, bounce and pages past 10 pages', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const { sequence, ana, ben } = yield* makePair('sync');
				const cohort = yield* cohortOf(admin, 'Sync Wave', sequence, [ana, ben]);
				const apollo = fakeApollo({
					pagedMessages: (op) => {
						if (op.query?.['emailer_message_stats[]'] === 'unsubscribed') {
							return { emailer_messages: [], pagination: { total_pages: 1 } };
						}
						const cursor = op.query?.['completed_at[gte]'];
						const page = Number(op.query?.['page'] ?? 1);
						// Window 1 reports 12 total pages so page 10 stops and advances cursor to 2026-11-10T10:00:00Z.
						if (cursor === undefined) {
							return {
								emailer_messages:
									page === 10
										? [
												{
													id: 'msg-w1-10',
													contact_id: 'apollo:ana@sync.test',
													campaign_position: 1,
													completed_at: '2026-11-10T10:00:00Z',
													replied: true
												}
											]
										: [
												{
													id: `msg-w1-${page}`,
													contact_id: 'apollo:ana@sync.test',
													campaign_position: 1,
													completed_at: `2026-11-10T0${page}:00:00Z`
												}
											],
								pagination: { total_pages: 12 }
							};
						}
						// Window 2 overlaps msg-w1-10 (deduped by id) and delivers ben's bounce past page 10.
						return {
							emailer_messages: [
								{
									id: 'msg-w1-10',
									contact_id: 'apollo:ana@sync.test',
									campaign_position: 1,
									completed_at: '2026-11-10T10:00:00Z',
									replied: true
								},
								{
									id: 'msg-w2-11',
									contact_id: 'apollo:ben@sync.test',
									campaign_position: 1,
									completed_at: '2026-11-10T11:00:00Z',
									bounce: true
								}
							],
							pagination: { total_pages: 1 }
						};
					}
				});
				t.fakes.links.answer = apollo.answer;
				yield* admin.run('launch_cohort', { cohort }, JobResult);
				yield* t.run_due();
				yield* admin.run('sync_cohort', { cohort }, JobResult);
				yield* t.run_due();

				const rows = yield* membersOf(admin, cohort);
				expect(rows['Ana sync']).toMatchObject({ step: 1, replied: true, stopped: null });
				expect(rows['Ben sync']).toMatchObject({ step: 1, replied: false, stopped: 'bounced' });
				expect(
					(yield* admin.query.cohorts({ name: 'row', where: { id: { eq: cohort } } })).rows[0]
				).toMatchObject({ replied_count: 1, stopped_count: 1 });
			})
		);

		it.effect('a lead is in one active cohort at a time and joins only under the CRM policy', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const sales = yield* t.as(yield* member(t, ['sales', 'crm']));
				const outsider = yield* t.as(yield* member(t, []));
				const { sequence, ana, ben } = yield* makePair('exclusive');
				const first = yield* cohortOf(admin, 'Exclusive First', sequence, []);

				expect(
					yield* Effect.flip(outsider.create.cohort_members([{ cohort: first, contact: ana }]))
				).toMatchObject({ _tag: 'ActRefused' });

				expect((yield* sales.create.cohort_members([{ cohort: first, contact: ana }])).kind).toBe(
					'committed'
				);

				expect(
					yield* Effect.flip(admin.create.cohort_members([{ cohort: first, contact: ana }]))
				).toMatchObject({ _tag: 'ActRefused' });

				const second = yield* cohortOf(admin, 'Exclusive Second', sequence, [ben]);
				const refused = yield* Effect.flip(
					admin.create.cohort_members([{ cohort: second, contact: ana }])
				);
				expect(refused).toMatchObject({ _tag: 'ActRefused' });
				expect(refused.message).toContain('active cohort');

				const offered = yield* sales.query.contacts({
					name: 'default',
					where: {
						id: { in: [ana, ben] },
						company_id: { is: { cohort_memberships: { none: { active: { eq: true } } } } }
					}
				});
				expect(offered.rows).toEqual([]);

				yield* sales.update.cohorts([
					{ target: yield* t.target('cohorts', first), set: { status: 'done' } }
				]);
				const intoDone = yield* Effect.flip(
					sales.create.cohort_members([{ cohort: first, contact: ben }])
				);
				expect(intoDone).toMatchObject({ _tag: 'ActRefused', field: 'cohort' });
				expect(intoDone.message).toContain('done');

				const joined = yield* sales.create.cohort_members([{ cohort: second, contact: ana }]);
				expect(joined.kind).toBe('committed');
			})
		);
	}
);
