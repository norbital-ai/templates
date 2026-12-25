import { workspace, recordAt } from './workspace.js';
import { Effect } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
/** Customer activity, issues and files follow their project's customer through every write. */
import { expect, it } from '@effect/vitest';
import { committed } from '@norbital-ai/fuselage-cli/test';
it.live('activities infers its customer and follows project changes', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const customers: Id<'companies'>[] = [];
		const projects: Id<'projects'>[] = [];
		for (const name of ['North customer', 'South customer']) {
			const customer = yield* admin.create.companies([{ name }]);
			customers.push(committed(customer).of('companies').id);
			const project = yield* admin.create.projects([
				{
					name,
					company_id: committed(customer).of('companies').id
				}
			]);
			projects.push(committed(project).of('projects').id);
		}
		const created = yield* admin.create.activities([
			{
				subject: 'Customer call',
				project_id: recordAt(projects, 0)
			}
		]);
		const id = committed(created).of('activities').id;
		expect(
			(yield* admin.query.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 }))
				.rows[0] ?? null
		).toMatchObject({ company: customers[0] });
		expect(
			(yield* admin.update.activities([
				{
					target: yield* t.target('activities', id),
					set: { project_id: recordAt(projects, 1), company: recordAt(customers, 0) }
				}
			])).kind
		).toBe('committed');
		expect(
			(yield* admin.query.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 }))
				.rows[0] ?? null
		).toMatchObject({ company: customers[1] });
		expect(
			(yield* admin.update.activities([
				{
					target: yield* t.target('activities', id),
					set: { project_id: null, company: recordAt(customers, 0) }
				}
			])).kind
		).toBe('committed');
		expect(
			(yield* admin.query.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 }))
				.rows[0] ?? null
		).toMatchObject({
			company: customers[0],
			project_id: null
		});
	}).pipe(Effect.scoped)
);
