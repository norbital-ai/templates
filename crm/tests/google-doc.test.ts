/**
 * Documents link Google Docs, and a meeting's minutes are written into the ones marked for them by a system agent
 * (scripted here). The agent starts only when a connection it could use exists; without one a person is told once what
 * to connect.
 */
import { expect, layer } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import { committed, JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { answeringModel } from './model.js';
import { member, runRows, webSearch, wireAct, sharedWorkspace } from './workspace.js';

const DOCUMENT = 'https://docs.google.com/document/d/1SyntheticDocumentForTheTests_0-aB';

type Linked = {
	readonly of: 'job' | 'company' | 'another job';
	readonly name: string;
	readonly takes: boolean;
};

const JOB_NOTES: Linked = { of: 'job', name: 'job', takes: true };
const COMPANY_NOTES: Linked = { of: 'company', name: 'company', takes: true };

const model = answeringModel((prompt) =>
	prompt.includes('Google Docs document the team keeps')
		? 'Done.'
		: prompt.includes('From the transcript below write')
			? {
					summary: '- Pilot agreed.',
					decisions: ['Start with one depot'],
					requirements: ['Works offline'],
					actions: []
				}
			: null
);

const documentPrompts = (fromIndex: number) =>
	model.prompts
		.slice(fromIndex)
		.filter((prompt) => prompt.includes('Google Docs document the team keeps'));

const clearMcp = Effect.fnUntraced(function* (t: Kit) {
	const admin = yield* t.as(t.admin);
	const rows = (yield* admin.query.sys_integration({
		name: 'default',
		where: { integration: { eq: 'mcp' } }
	})).rows;
	if (rows.length > 0) {
		yield* admin.delete.sys_integration(
			rows.map((row) => ({
				target: { id: row.id, revision: row.revision }
			}))
		);
	}
});

const connection = Effect.fnUntraced(function* (
	t: Kit,
	configuration: {
		readonly account: 'workspace' | 'personal';
		readonly policies: readonly string[];
	},
	state = 'connected'
) {
	const made = yield* (yield* t.as(t.admin)).create.sys_integration([
		{
			integration: 'mcp',
			name: 'Google Docs',
			owner: null,
			configuration: { url: 'https://docs.example.test/mcp', ...configuration }
		}
	]);
	yield* t.db.write({
		text: 'UPDATE sys_integration SET status = $2::jsonb WHERE id = $1',
		params: [committed(made).of('sys_integration').id, JSON.stringify({ state })]
	});
});

const tasks = (t: Kit) =>
	t.db.rows(Schema.Struct({ id: Schema.String }), {
		text: "SELECT id FROM sys_conversation WHERE kind = 'task'",
		params: []
	});

const meeting = Effect.fnUntraced(function* (
	t: Kit,
	input: { readonly tag: string; readonly linked: readonly Linked[]; readonly owned: boolean }
) {
	const owner = yield* member(t, ['sales', 'crm']);
	const admin = yield* t.as(t.admin);
	const made = yield* admin.create.companies([{ name: `Harbour ${input.tag}` }]);
	const company = committed(made).of('companies').id;
	const jobs = {
		job: committed(
			yield* admin.create.projects([{ name: `Portal ${input.tag}`, company_id: company }])
		).of('projects').id,
		'another job': committed(
			yield* admin.create.projects([{ name: `Depot ${input.tag}`, company_id: company }])
		).of('projects').id,
		company: null
	};
	for (const one of input.linked)
		yield* admin.create.project_documents([
			{
				title: one.name,
				company,
				project_id: jobs[one.of],
				google_doc: `${DOCUMENT}-${one.name}/edit`,
				meeting_notes: one.takes
			}
		]);
	const upload = yield* admin.upload('meeting_recordings.audio', {
		name: 'kickoff.m4a',
		mime: 'audio/mp4',
		bytes: new Uint8Array([1, 2, 3])
	});
	if (upload.kind !== 'committed') throw new Error(JSON.stringify(upload));
	const created = yield* admin.create.activities([
		{
			kind: 'meeting',
			subject: 'Kickoff',
			project_id: jobs.job,
			attendees: ['ana@harbour.test'],
			owner: input.owned ? owner.id : null
		}
	]);
	const id = committed(created).of('activities').id;
	yield* admin.create.meeting_recordings([
		{
			meeting: id,
			audio: upload.output,
			transcription: 'done',
			segments: [{ speaker: 'S1', start: 0, end: 3, text: 'Drivers need an offline mode.' }]
		}
	]);
	yield* t.run_due();
	return { id, owner };
});

const minutes = Effect.fnUntraced(function* (
	t: Kit,
	activity: Id<'activities'>,
	forMember?: string
) {
	yield* (yield* t.as(t.admin)).run('meeting_notes', { meeting: activity }, JobResult);
	yield* t.run_due();
	yield* t.settled();
	return yield* t.db.rows(Schema.Struct({ member: Schema.String, title: Schema.String }), {
		text:
			forMember === undefined
				? "SELECT member, title FROM sys_notification WHERE title LIKE '%Google Doc%'"
				: "SELECT member, title FROM sys_notification WHERE title LIKE '%Google Doc%' AND member = $1",
		params: forMember === undefined ? [] : [forMember]
	});
});

layer(
	sharedWorkspace({
		now: '2026-10-01T02:00:00Z',
		ports: model.ports,
		host: webSearch
	}),
	{ excludeTestServices: true }
)('google docs', (it) => {
	it.effect('a document links only a Google Docs document', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const made = yield* admin.create.companies([{ name: 'Harbour Link Validation' }]);
			const company = committed(made).of('companies').id;
			const linked = yield* admin.create.project_documents([
				{ title: 'Notes', company, google_doc: `${DOCUMENT}/edit?tab=t.0` }
			]);
			const document = yield* t.target(
				'project_documents',
				committed(linked).of('project_documents').id
			);
			for (const link of [
				'https://docs.google.com/spreadsheets/d/1SyntheticDocumentForTheTests_0-aB/edit',
				'https://docs.google.com.example.test/document/d/1SyntheticDocumentForTheTests_0-aB',
				'https://docs.google.com/document/d/',
				'https://example.test/?to=https://docs.google.com/document/d/1SyntheticDocumentForTheTests_0-aB'
			])
				for (const [callable, input] of [
					['project_documents.create', [{ title: 'Plan', company, google_doc: link }]],
					['project_documents.update', [{ target: document, set: { google_doc: link } }]]
				] as const)
					expect(yield* Effect.flip(wireAct(t, t.admin, callable, input))).toMatchObject({
						_tag: 'ActRefused',
						message: expect.stringContaining('https://docs.google.com/document/d/')
					});
			yield* admin.update.project_documents([{ target: document, set: { google_doc: null } }]);
		})
	);

	it.effect('a linked Google Doc alone starts no extraction; a document with text does', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const made = yield* admin.create.companies([{ name: 'Harbour Extraction Check' }]);
			const company = committed(made).of('companies').id;
			const job = yield* admin.create.projects([{ name: 'Portal', company_id: company }]);
			const project_id = committed(job).of('projects').id;
			const baseRuns = (yield* runRows(t, 'update_requirements')).length;
			const extracted = Effect.fnUntraced(function* (
				set: { readonly google_doc: string } | { readonly markdown_body: string }
			) {
				yield* admin.create.project_documents([{ title: 'Plan', company, project_id, ...set }]);
				t.clock.advance('10min');
				yield* t.run_due();
				return (yield* runRows(t, 'update_requirements')).length - baseRuns;
			});
			expect(yield* extracted({ google_doc: DOCUMENT })).toBe(0);
			// One text document queues both job SOW extraction ({ project }) and customer profile ({ company }).
			expect(yield* extracted({ markdown_body: 'Go live in March.' })).toBe(2);
		})
	);

	it.effect('the minutes are written into the job’s document once, and nobody is told', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* clearMcp(t);
			yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
			const startPrompts = model.prompts.length;
			const startTasks = (yield* tasks(t)).length;
			const startRuns = (yield* runRows(t, 'write_meeting_document')).length;
			const made = yield* meeting(t, {
				tag: 'job-doc',
				linked: [{ of: 'job', name: 'proposal', takes: false }, JOB_NOTES, COMPANY_NOTES],
				owned: true
			});
			expect(yield* minutes(t, made.id, made.owner.id)).toEqual([]);

			expect((yield* tasks(t)).length - startTasks).toBe(1);
			const [prompt, ...more] = documentPrompts(startPrompts);
			expect(more).toEqual([]);
			expect(prompt).toContain(`Document: "job" ${DOCUMENT}-job/edit`);
			expect(prompt).toContain('Meeting: "Kickoff" on 2026-10-01');
			expect(prompt).toContain('Who met: ana@harbour.test');
			expect(prompt).toContain('## Requirements\n\n- Works offline');
			expect(prompt).toContain(`meeting ${made.id}, owner ${made.owner.id}`);
			expect(
				(yield* runRows(t, 'write_meeting_document')).slice(startRuns).map((run) => run.state)
			).toEqual(['succeeded']);
		})
	);

	it.effect(
		'a meeting whose job has no document for it goes into every one of its company’s that takes them',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* clearMcp(t);
				yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
				const startPrompts = model.prompts.length;
				const made = yield* meeting(t, {
					tag: 'company-fallback',
					linked: [
						{ of: 'job', name: 'proposal', takes: false },
						{ of: 'another job', name: 'depot', takes: true },
						COMPANY_NOTES,
						{ of: 'company', name: 'minutes', takes: true }
					],
					owned: true
				});
				yield* minutes(t, made.id, made.owner.id);
				expect(
					documentPrompts(startPrompts)
						.map((prompt) => /^Document: .*$/m.exec(prompt)?.[0])
						.toSorted()
				).toEqual(
					['company', 'minutes'].map((name) => `Document: "${name}" ${DOCUMENT}-${name}/edit`)
				);
			})
	);

	it.effect('with no document that takes the meetings, no agent starts and nobody is told', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* clearMcp(t);
			yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
			const startTasks = (yield* tasks(t)).length;
			const made = yield* meeting(t, {
				tag: 'none-takes',
				linked: [{ of: 'job', name: 'proposal', takes: false }],
				owned: true
			});
			expect(yield* minutes(t, made.id, made.owner.id)).toEqual([]);
			expect((yield* tasks(t)).length).toBe(startTasks);
		})
	);

	it.effect(
		'with no connection the agent could use, none starts and the meeting’s owner is told once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* clearMcp(t);
				yield* connection(t, { account: 'personal', policies: ['hq_automation'] });
				yield* connection(t, { account: 'workspace', policies: ['sales'] });
				yield* connection(t, { account: 'workspace', policies: ['hq_automation'] }, 'unpaired');
				const startPrompts = model.prompts.length;
				const startTasks = (yield* tasks(t)).length;
				const first = yield* meeting(t, { tag: 'no-conn', linked: [JOB_NOTES], owned: true });
				const told = [{ member: first.owner.id, title: 'Google Doc not updated: Kickoff' }];
				expect(yield* minutes(t, first.id, first.owner.id)).toEqual(told);
				expect((yield* tasks(t)).length).toBe(startTasks);
				expect(documentPrompts(startPrompts)).toEqual([]);
				expect(yield* minutes(t, first.id, first.owner.id)).toEqual(told);
			})
	);

	it.effect('whoever works the CRM is told of a meeting nobody owns', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* clearMcp(t);
			const made = yield* meeting(t, { tag: 'unowned', linked: [JOB_NOTES], owned: false });
			expect(yield* minutes(t, made.id, made.owner.id)).toEqual([
				{ member: made.owner.id, title: 'Google Doc not updated: Kickoff' }
			]);
		})
	);
});
