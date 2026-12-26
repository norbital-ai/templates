/** The data rules the apps rely on, through the real write pipeline. */
import { expect, layer } from '@effect/vitest';
import { Effect } from 'effect';
import { Instant, PlainDate, type ModelName } from '@norbital-ai/fuselage';
import { committed, TestWorkspace, type WriteAnswer } from '@norbital-ai/fuselage-cli/test';
import { sharedWorkspace, wireAct, member } from './workspace.js';

const committedId = <const C extends ModelName>(o: WriteAnswer, model: C) =>
	committed(o).of(model).id;

layer(sharedWorkspace({ now: '2026-10-01T02:00:00Z' }), { excludeTestServices: true })(
	'workspace',
	(it) => {
		const fixture = Effect.fnUntraced(function* (tag: string) {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const company = committedId(
				yield* admin.create.companies([{ name: `Harbourline ${tag}` }]),
				'companies'
			);
			const contact = committedId(
				yield* admin.create.contacts([
					{
						full_name: `Marcus ${tag}`,
						job_title: 'Head of operations',
						email: `marcus.${tag}@example.test`,
						company_id: company,
						company_signatory: true
					}
				]),
				'contacts'
			);
			const project = committedId(
				yield* admin.create.projects([{ name: `Warehouse app ${tag}`, company_id: company }]),
				'projects'
			);
			return { t, admin, company, contact, project };
		});

		it.effect('a follow-up files itself under its contact’s company', () =>
			Effect.gen(function* () {
				const { admin, company, contact } = yield* fixture('followup');
				const id = committedId(
					yield* admin.create.tasks([
						{
							kind: 'follow_up',
							subject: 'Send the revised quote',
							due_on: PlainDate.make('2026-10-09'),
							contact_id: contact
						}
					]),
					'tasks'
				);
				expect(
					(yield* admin.query.tasks({ name: 'due', where: { id: { eq: id } }, limit: 1 })).rows[0]
						?.company?.id
				).toBe(company);
			})
		);

		it.effect('a sales member makes a company a client; only an administrator reverts it', () =>
			Effect.gen(function* () {
				const { t, admin, company } = yield* fixture('stage');
				const sales = yield* t.as(yield* member(t, ['sales', 'crm']));
				const won = [
					{ target: yield* t.target('companies', company), set: { stage: 'client' as const } }
				];
				const background = yield* t.as(yield* member(t, ['hq_automation']));
				expect(yield* Effect.flip(background.update.companies(won))).toMatchObject({
					_tag: 'ActRefused'
				});
				expect((yield* sales.update.companies(won)).kind).toBe('committed');
				const back = [
					{ target: yield* t.target('companies', company), set: { stage: 'qualified' as const } }
				];
				expect(yield* Effect.flip(sales.update.companies(back))).toMatchObject({
					_tag: 'ActRefused'
				});
				expect((yield* admin.update.companies(back)).kind).toBe('committed');
			})
		);

		it.effect(
			'sales members manage company-hub jobs, potential projects, tasks, and job issues',
			() =>
				Effect.gen(function* () {
					const { t, company, contact, project } = yield* fixture('hub');
					const sales = yield* t.as(yield* member(t, ['sales', 'crm']));
					const created = yield* sales.transaction([
						sales.create.potential_projects([
							{ company, summary: 'Automated customs manifest intake', rank: 1, status: 'kept' }
						]),
						sales.create.issues([
							{
								title: 'Barcode scanner drops offline scans',
								severity: 'high',
								status: 'open',
								project_id: project,
								owner_id: contact
							}
						]),
						sales.create.tasks([
							{
								subject: 'Confirm UAT dates',
								kind: 'task',
								due_on: PlainDate.make('2026-10-12'),
								project_id: project
							}
						])
					]);
					const issueId = committed(created).of('issues').id;
					const taskId = committed(created).of('tasks').id;
					const potentialId = committed(created).of('potential_projects').id;
					const queried = yield* Effect.all(
						{
							issues: sales.query.issues({
								name: 'default',
								where: { id: { eq: issueId } },
								limit: 1
							}),
							tasks: sales.query.tasks({
								name: 'default',
								where: { id: { eq: taskId } },
								limit: 1
							}),
							potential_projects: sales.query.potential_projects({
								name: 'row',
								where: { id: { eq: potentialId } },
								limit: 1
							})
						},
						{ concurrency: 'unbounded' }
					);
					expect(queried.issues.rows[0]).toMatchObject({
						company: { id: company },
						project_id: { id: project },
						severity: 'high'
					});
					expect(queried.tasks.rows[0]).toMatchObject({
						company: { id: company },
						project_id: { id: project }
					});
					expect(queried.potential_projects.rows[0]).toMatchObject({
						company,
						summary: 'Automated customs manifest intake',
						status: 'kept'
					});
				})
		);

		it.effect(
			'refuses cross-company lead_contact_id and protects derived fields from crm writes',
			() =>
				Effect.gen(function* () {
					const { t, admin, company, contact, project } = yield* fixture('guards');
					const otherCompany = committedId(
						yield* admin.create.companies([{ name: 'Other Corp Guards' }]),
						'companies'
					);
					const outsider = committedId(
						yield* admin.create.contacts([
							{
								full_name: 'Outsider Lead',
								email: 'outsider.guards@example.test',
								company_id: otherCompany
							}
						]),
						'contacts'
					);

					expect(
						yield* Effect.flip(
							admin.create.projects([
								{ name: 'Bad lead job', company_id: company, lead_contact_id: outsider }
							])
						)
					).toMatchObject({ _tag: 'ActRefused', field: 'lead_contact_id' });

					expect(
						yield* Effect.flip(
							admin.update.projects([
								{
									target: yield* t.target('projects', project),
									set: { lead_contact_id: outsider }
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused', field: 'lead_contact_id' });

					expect(
						(yield* admin.update.projects([
							{
								target: yield* t.target('projects', project),
								set: { lead_contact_id: contact }
							}
						])).kind
					).toBe('committed');

					const sales = yield* member(t, ['sales', 'crm']);
					const settingsId = committedId(
						yield* admin.create.workspace_settings([{ seller_name: 'Acme' }]),
						'workspace_settings'
					);

					for (const [callable, set] of [
						[
							'companies.update',
							{
								target: yield* t.target('companies', company),
								set: { researched_at: Instant.make('2026-10-01T02:00:00Z') }
							}
						],
						[
							'companies.update',
							{
								target: yield* t.target('companies', company),
								set: { research: 'Injected research' }
							}
						],
						[
							'projects.update',
							{
								target: yield* t.target('projects', project),
								set: { generation_error: 'Fake error' }
							}
						],
						[
							'workspace_settings.update',
							{
								target: yield* t.target('workspace_settings', settingsId),
								set: { apollo_field_id: 'forged-field' }
							}
						]
					] as const) {
						expect(yield* Effect.flip(wireAct(t, sales, callable, [set]))).toMatchObject({
							_tag: 'ActRefused'
						});
					}

					const asSales = yield* t.as(sales);
					expect(
						(yield* asSales.transaction([
							asSales.update.companies([
								{
									target: yield* t.target('companies', company),
									set: { notes: 'Updated by sales' }
								}
							]),
							asSales.update.projects([
								{
									target: yield* t.target('projects', project),
									set: { summary: 'Sales summary update' }
								}
							]),
							asSales.update.workspace_settings([
								{
									target: yield* t.target('workspace_settings', settingsId),
									set: { seller_name: 'Acme Updated' }
								}
							])
						])).kind
					).toBe('committed');
				})
		);
	}
);
