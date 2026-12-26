import { expect, layer } from '@effect/vitest';
import {
	sharedWorkspace,
	member,
	recordAt,
	required,
	nativeId,
	idOf,
	ofKind
} from './workspace.js';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { activitySlices } from '../src/lib/activity-timeline.js';

const TimelineRows = Schema.Array(
	Schema.Struct({
		id: idOf('activities'),
		kind: ofKind({
			kind: 'enum',
			values: ['note', 'recording', 'call', 'message', 'meeting', 'milestone']
		}),
		subject: Schema.String,
		occurred_at: ofKind({ kind: 'instant' }),
		source_key: Schema.NullOr(Schema.String),
		thread_key: Schema.NullOr(Schema.String),
		project_id: Schema.NullOr(idOf('projects'))
	})
);

layer(sharedWorkspace(), { excludeTestServices: true })('activity timeline', (it) => {
	it.effect(
		'keeps the conversation chronological while follow-ups use native task completion',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const companyResult = yield* admin.create.companies([{ name: 'Timeline customer' }]);
				const company = committed(companyResult).of('companies').id;
				expect(
					(yield* admin.create.activities([
						{
							kind: 'meeting',
							subject: 'Demo',
							company,
							occurred_at: Instant.make('2026-10-02T10:00:00Z')
						},
						{
							kind: 'message',
							subject: 'Email enquiry',
							company,
							occurred_at: Instant.make('2026-10-02T08:00:00Z'),
							transport: 'email',
							detail: 'Can we arrange a demo?'
						},
						{
							kind: 'note',
							subject: 'Requirements',
							company,
							occurred_at: Instant.make('2026-10-02T09:00:00Z')
						}
					])).kind
				).toBe('committed');
				const task = yield* admin.create.tasks([
					{
						kind: 'follow_up',
						subject: 'Send proposal',
						company,
						due_on: PlainDate.make('2026-10-03')
					}
				]);
				const target = committed(task).of('tasks');
				expect(
					(yield* admin.update.tasks([
						{ target: { id: target.id, revision: target.revision }, set: { status: 'done' } }
					])).kind
				).toBe('committed');
				expect(
					(yield* admin.query.activities({
						name: 'row',
						where: { company: { eq: company } },
						order_by: { occurred_at: 'desc' }
					})).rows.map((r) => r['subject'])
				).toEqual(['Demo', 'Requirements', 'Email enquiry']);
				expect(
					(yield* admin.query.tasks({ name: 'default', where: { id: { eq: target.id } } })).rows[0]
				).toMatchObject({ subject: 'Send proposal', status: 'done', company: { id: company } });
			})
	);

	it.effect(
		'keeps project conversation slices chronological across history batches and separates users and long gaps',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const users = [yield* member(t, ['sales', 'crm']), yield* member(t, ['sales', 'crm'])];
				const company = yield* admin.create.companies([{ name: 'Slice fixture' }]);
				const projects = yield* admin.create.projects([
					{ name: 'First', company_id: committed(company).of('companies').id },
					{ name: 'Second', company_id: committed(company).of('companies').id }
				]);
				if (projects.kind !== 'committed') throw new Error('Missing projects');
				const created = yield* admin.create.activities(
					[
						{ subject: 'b', occurred_at: Instant.make('2026-10-02T10:10:00Z') },
						{ subject: 'a', occurred_at: Instant.make('2026-10-02T10:00:00Z') },
						{ subject: 'c', occurred_at: Instant.make('2026-10-02T10:20:00Z') },
						{ subject: 'd', occurred_at: Instant.make('2026-10-02T11:00:00Z') },
						{
							subject: 'e',
							occurred_at: Instant.make('2026-10-02T10:15:00Z'),
							source_user: recordAt(users, 1).id
						},
						{
							subject: 'f',
							occurred_at: Instant.make('2026-10-02T10:16:00Z'),
							project_id: recordAt(
								projects.records.filter((record) => record.model === 'projects'),
								1
							).id
						}
					].map((row) => ({
						kind: 'message' as const,
						source_key: 'phone',
						source_user: recordAt(users).id,
						thread_key: 'group',
						project_id: committed(projects).of('projects').id,
						...row
					}))
				);
				if (created.kind !== 'committed') throw new Error('Missing messages');
				const rows = (yield* Schema.decodeUnknownEffect(TimelineRows)(
					(yield* admin.query.activities({
						name: 'row',
						where: {
							id: {
								in: created.records
									.filter((record) => record.model === 'activities')
									.map((record) => nativeId('activities', record.id))
							}
						}
					})).rows
				)).map((row) => ({
					...row,
					source_user: recordAt(users, row.subject === 'e' ? 1 : 0).id
				}));
				const id = (subject: string) => required(rows.find((row) => row.subject === subject)).id;
				const slices = activitySlices([...rows, recordAt(rows, 0)]);
				expect(slices).toHaveLength(5);
				expect(slices[0]?.messages.map((row) => row.id)).toEqual([id('d')]);
				expect(slices.find((slice) => slice.id === id('c'))?.messages.map((row) => row.id)).toEqual(
					[id('c')]
				);
				expect(slices.find((slice) => slice.id === id('a'))?.messages.map((row) => row.id)).toEqual(
					[id('a'), id('b')]
				);
			})
	);
});
