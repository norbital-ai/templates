/** The data rules the apps rely on, through the real write pipeline. */
import { expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { PlainDate, type ModelName } from '@norbital-ai/fuselage';
import { committed, type WriteAnswer } from '@norbital-ai/fuselage-cli/test';
import { workspace, wireAct, member } from './workspace.js';
const committedId = <const C extends ModelName>(o: WriteAnswer, model: C) =>
	committed(o).of(model).id;
const fixture = Effect.fnUntraced(function* () {
	const t = yield* workspace({ now: '2026-10-01T02:00:00Z' });
	const admin = yield* t.as(t.admin);
	const company = committedId(
		yield* admin.create.companies([{ name: 'Harbourline Logistics' }]),
		'companies'
	);
	const contact = committedId(
		yield* admin.create.contacts([
			{
				full_name: 'Marcus Lee',
				job_title: 'Head of operations',
				email: 'Marcus.Lee@Example.test',
				company_id: company,
				company_signatory: true
			}
		]),
		'contacts'
	);
	const project = committedId(
		yield* admin.create.projects([{ name: 'Warehouse tracking app', company_id: company }]),
		'projects'
	);
	return { t, company, contact, project };
});
it.live('a follow-up files itself under its contact’s company', () =>
	Effect.gen(function* () {
		const { t, company, contact } = yield* fixture();
		const admin = yield* t.as(t.admin);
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
	}).pipe(Effect.scoped)
);
it.live('a sales member makes a company a client; only an administrator reverts it', () =>
	Effect.gen(function* () {
		const { t, company } = yield* fixture();
		const sales = yield* t.as(yield* member(t, ['sales', 'crm']));
		const won = [
			{ target: yield* t.target('companies', company), set: { stage: 'client' as const } }
		];
		// background work, its agents included, never decides it
		const background = yield* t.as(yield* member(t, ['hq_automation']));
		expect(yield* Effect.flip(background.update.companies(won))).toMatchObject({
			_tag: 'ActRefused'
		});
		expect((yield* sales.update.companies(won)).kind).toBe('committed');
		const back = [
			{ target: yield* t.target('companies', company), set: { stage: 'qualified' as const } }
		];
		expect(yield* Effect.flip(sales.update.companies(back))).toMatchObject({ _tag: 'ActRefused' });
		expect((yield* (yield* t.as(t.admin)).update.companies(back)).kind).toBe('committed');
	}).pipe(Effect.scoped)
);
it.live('notes are read-only', () =>
	Effect.gen(function* () {
		const { t } = yield* fixture();
		expect(yield* (yield* t.as(t.admin)).query.notes({ name: 'default' })).toMatchObject({
			rows: []
		});
		expect(yield* Effect.flip(wireAct(t, t.admin, 'notes.create', [{ title: 'x' }]))).toMatchObject(
			{
				_tag: 'ActRefused'
			}
		);
	}).pipe(Effect.scoped)
);

it.live('sales members manage company-hub jobs, potential projects, tasks, and job issues', () =>
	Effect.gen(function* () {
		const { t, company, contact, project } = yield* fixture();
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
				tasks: sales.query.tasks({ name: 'default', where: { id: { eq: taskId } }, limit: 1 }),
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
	}).pipe(Effect.scoped)
);
