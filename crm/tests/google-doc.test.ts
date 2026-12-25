/**
 * Documents link Google Docs, and a meeting's minutes are written into the ones marked for them by a system agent
 * (scripted here). The agent starts only when a connection it could use exists; without one a person is told once what
 * to connect.
 */
import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import type { Id } from '@norbital-ai/fuselage';
import { committed, JobResult, type Kit } from '@norbital-ai/fuselage-cli/test';
import { answeringModel } from './model.js';
import { member, runRows, webSearch, wireAct, workspace } from './workspace.js';

const DOCUMENT = 'https://docs.google.com/document/d/1SyntheticDocumentForTheTests_0-aB';

it.live('a document links only a Google Docs document', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const admin = yield* t.as(t.admin);
		const made = yield* admin.act({ 'companies.create': [{ name: 'Harbour' }] });
		const company = committed(made).of('companies').id;
		const linked = yield* admin.act({
			'project_documents.create': [
				{ title: 'Notes', company, google_doc: `${DOCUMENT}/edit?tab=t.0` }
			]
		});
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
		// a link is removed like any other value
		yield* admin.act({
			'project_documents.update': [{ target: document, set: { google_doc: null } }]
		});
	}).pipe(Effect.scoped)
);

it.live('a linked Google Doc alone starts no extraction; a document with text does', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ now: '2026-10-01T02:00:00Z' });
		const admin = yield* t.as(t.admin);
		const made = yield* admin.act({ 'companies.create': [{ name: 'Harbour' }] });
		const company = committed(made).of('companies').id;
		const job = yield* admin.act({
			'projects.create': [{ name: 'Portal', company_id: company }]
		});
		const project_id = committed(job).of('projects').id;
		const extracted = Effect.fnUntraced(function* (
			set: { readonly google_doc: string } | { readonly markdown_body: string }
		) {
			yield* admin.act({
				'project_documents.create': [{ title: 'Plan', company, project_id, ...set }]
			});
			t.clock.advance('10min');
			yield* t.run_due();
			return (yield* runRows(t, 'update_requirements')).length;
		});
		expect(yield* extracted({ google_doc: DOCUMENT })).toBe(0);
		expect(yield* extracted({ markdown_body: 'Go live in March.' })).toBe(1);
	}).pipe(Effect.scoped)
);

/** What is linked: whose document, its name (the end of its link), and whether it takes the meetings. */
type Linked = {
	readonly of: 'job' | 'company' | 'another job';
	readonly name: string;
	readonly takes: boolean;
};
/** A client meeting with a transcript, on a job with `linked` documents about; `owned` says whether a member owns it. */
const meeting = Effect.fnUntraced(function* (
	t: Kit,
	input: { readonly linked: readonly Linked[]; readonly owned: boolean }
) {
	const owner = yield* member(t, ['sales', 'crm']);
	const admin = yield* t.as(t.admin);
	const made = yield* admin.act({ 'companies.create': [{ name: 'Harbour' }] });
	const company = committed(made).of('companies').id;
	const jobs = {
		job: committed(
			yield* admin.act({ 'projects.create': [{ name: 'Portal', company_id: company }] })
		).of('projects').id,
		'another job': committed(
			yield* admin.act({ 'projects.create': [{ name: 'Depot', company_id: company }] })
		).of('projects').id,
		company: null
	};
	for (const one of input.linked)
		yield* admin.act({
			'project_documents.create': [
				{
					title: one.name,
					company,
					project_id: jobs[one.of],
					google_doc: `${DOCUMENT}-${one.name}/edit`,
					meeting_notes: one.takes
				}
			]
		});
	const upload = yield* admin.upload('meeting_recordings.audio', {
		name: 'kickoff.m4a',
		mime: 'audio/mp4',
		bytes: new Uint8Array([1, 2, 3])
	});
	if (upload.kind !== 'committed') throw new Error(JSON.stringify(upload));
	const created = yield* admin.act({
		'activities.create': [
			{
				kind: 'meeting',
				subject: 'Kickoff',
				project_id: jobs.job,
				attendees: ['ana@harbour.test'],
				owner: input.owned ? owner.id : null
			}
		]
	});
	const id = committed(created).of('activities').id;
	yield* admin.act({
		'meeting_recordings.create': [
			{
				meeting: id,
				audio: upload.output,
				transcription: 'done',
				segments: [{ speaker: 'S1', start: 0, end: 3, text: 'Drivers need an offline mode.' }]
			}
		]
	});
	yield* t.run_due();
	return { id, owner };
});
const JOB_NOTES: Linked = { of: 'job', name: 'job', takes: true };
const COMPANY_NOTES: Linked = { of: 'company', name: 'company', takes: true };

/** Writes the minutes and lets the document run finish; answers who was told what of the document. */
const minutes = Effect.fnUntraced(function* (t: Kit, activity: Id<'activities'>) {
	yield* (yield* t.as(t.admin)).run('meeting_notes', { meeting: activity }, JobResult);
	yield* t.run_due();
	yield* t.settled();
	return yield* t.db.rows(Schema.Struct({ member: Schema.String, title: Schema.String }), {
		text: "SELECT member, title FROM sys_notification WHERE title LIKE '%Google Doc%'",
		params: []
	});
});

/** An MCP connection as an administrator added it; `state` is what the host last said of it. */
const connection = Effect.fnUntraced(function* (
	t: Kit,
	configuration: {
		readonly account: 'workspace' | 'personal';
		readonly policies: readonly string[];
	},
	state = 'connected'
) {
	const made = yield* (yield* t.as(t.admin)).act({
		'sys_integration.create': [
			{
				integration: 'mcp',
				name: 'Google Docs',
				owner: null,
				configuration: { url: 'https://docs.example.test/mcp', ...configuration }
			}
		]
	});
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

/** The research, minutes and document agent of one workspace. */
const scripted = () =>
	answeringModel((prompt) =>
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
const documentPrompts = (model: ReturnType<typeof scripted>) =>
	model.prompts.filter((prompt) => prompt.includes('Google Docs document the team keeps'));

it.live('the minutes are written into the job’s document once, and nobody is told', () =>
	Effect.gen(function* () {
		const model = scripted();
		const t = yield* workspace({
			now: '2026-10-01T02:00:00Z',
			ports: model.ports,
			host: webSearch
		});
		yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
		const made = yield* meeting(t, {
			linked: [{ of: 'job', name: 'proposal', takes: false }, JOB_NOTES, COMPANY_NOTES],
			owned: true
		});
		expect(yield* minutes(t, made.id)).toEqual([]);

		expect(yield* tasks(t)).toHaveLength(1);
		const [prompt, ...more] = documentPrompts(model);
		expect(more).toEqual([]);
		// the job's own document that takes them: not its proposal, nor its company's
		expect(prompt).toContain(`Document: "job" ${DOCUMENT}-job/edit`);
		expect(prompt).toContain('Meeting: "Kickoff" on 2026-10-01');
		expect(prompt).toContain('Who met: ana@harbour.test');
		expect(prompt).toContain('## Requirements\n\n- Works offline');
		// what it leaves when it cannot write: a follow-up on this meeting for its owner
		expect(prompt).toContain(`meeting ${made.id}, owner ${made.owner.id}`);
		// one run: it starts the agent and looks for nothing afterwards
		expect((yield* runRows(t, 'write_meeting_document')).map((run) => run.state)).toEqual([
			'succeeded'
		]);
	}).pipe(Effect.scoped)
);

it.live(
	'a meeting whose job has no document for it goes into every one of its company’s that takes them',
	() =>
		Effect.gen(function* () {
			const model = scripted();
			const t = yield* workspace({ ports: model.ports, host: webSearch });
			yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
			const made = yield* meeting(t, {
				linked: [
					{ of: 'job', name: 'proposal', takes: false },
					{ of: 'another job', name: 'depot', takes: true },
					COMPANY_NOTES,
					{ of: 'company', name: 'minutes', takes: true }
				],
				owned: true
			});
			yield* minutes(t, made.id);
			expect(
				documentPrompts(model)
					.map((prompt) => /^Document: .*$/m.exec(prompt)?.[0])
					.toSorted()
			).toEqual(
				['company', 'minutes'].map((name) => `Document: "${name}" ${DOCUMENT}-${name}/edit`)
			);
		}).pipe(Effect.scoped)
);

it.live('with no document that takes the meetings, no agent starts and nobody is told', () =>
	Effect.gen(function* () {
		const model = scripted();
		const t = yield* workspace({ ports: model.ports, host: webSearch });
		yield* connection(t, { account: 'workspace', policies: ['hq_automation'] });
		const made = yield* meeting(t, {
			linked: [{ of: 'job', name: 'proposal', takes: false }],
			owned: true
		});
		expect(yield* minutes(t, made.id)).toEqual([]);
		expect(yield* tasks(t)).toEqual([]);
	}).pipe(Effect.scoped)
);

it.live(
	'with no connection the agent could use, none starts and the meeting’s owner is told once',
	() =>
		Effect.gen(function* () {
			const model = scripted();
			const t = yield* workspace({ ports: model.ports, host: webSearch });
			// each person's own account, another policy's, and one not connected: none serves an agent nobody attends
			yield* connection(t, { account: 'personal', policies: ['hq_automation'] });
			yield* connection(t, { account: 'workspace', policies: ['sales'] });
			yield* connection(t, { account: 'workspace', policies: ['hq_automation'] }, 'unpaired');
			const first = yield* meeting(t, { linked: [JOB_NOTES], owned: true });
			const told = [{ member: first.owner.id, title: 'Google Doc not updated: Kickoff' }];
			expect(yield* minutes(t, first.id)).toEqual(told);
			expect(yield* tasks(t)).toEqual([]);
			expect(documentPrompts(model)).toEqual([]);
			// the next meeting says nothing more
			expect(yield* minutes(t, first.id)).toEqual(told);
		}).pipe(Effect.scoped)
);

it.live('whoever works the CRM is told of a meeting nobody owns', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ ports: scripted().ports, host: webSearch });
		const made = yield* meeting(t, { linked: [JOB_NOTES], owned: false });
		expect(yield* minutes(t, made.id)).toEqual([
			{ member: made.owner.id, title: 'Google Doc not updated: Kickoff' }
		]);
	}).pipe(Effect.scoped)
);
