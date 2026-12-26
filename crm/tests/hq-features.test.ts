import { expect, it, layer } from '@effect/vitest';
import { Effect, Layer, Schema } from 'effect';
import { Instant } from '@norbital-ai/fuselage';
import { Convert, Port, type Json } from '@norbital-ai/fuselage/engine';
import { committed, JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { linkCitations, parseResearch, parseUseCase } from '../src/lib/research.js';
import { answeringModel } from './model.js';
import { runRows, webSearch, sharedWorkspace, recordAt } from './workspace.js';

it('parses cited company research into clean markdown, references, and linked citations', () => {
	const raw = [
		'## Overview',
		'',
		'What it does. Acme regulates construction safety [1][2].',
		'',
		'## References',
		'',
		'[1] [Acme Charter](https://acme.example.org/charter)',
		'[2] [Annual Report](https://reports.example.com/2026)'
	].join('\n');

	const parsed = parseResearch(raw);
	expect(parsed.references).toHaveLength(2);
	expect(parsed.references[0]).toMatchObject({
		n: 1,
		title: 'Acme Charter',
		url: 'https://acme.example.org/charter',
		host: 'acme.example.org'
	});
	expect(parsed.markdown).toContain('**What it does.**');
	expect(parsed.markdown).toContain('[[1]](#hq-ref-1)');
	expect(parsed.markdown).toContain('[[2]](#hq-ref-2)');
	expect(parsed.markdown).not.toContain('Acme Charter');
});

it('parses use cases into title + body and links shared citations', () => {
	const parsed = parseResearch('[1] [Official Notice](https://notice.example.org/1)');
	const uc = parseUseCase('Field inspection: Mobile checklists with timestamped photos [1].');
	expect(uc.title).toBe('Field inspection');
	expect(linkCitations(uc.body, parsed.byNumber)).toBe(
		'Mobile checklists with timestamped photos [[1]](#hq-ref-1).'
	);
});

let answerPrompt: (prompt: string) => Json | null = () => null;
const model = answeringModel((prompt) => answerPrompt(prompt));
let ingestCall = 0;
const convert = Layer.succeed(Convert, {
	targets: [],
	convert: () => Port.unavailable('convert'),
	ingest: () =>
		Effect.sync(() => {
			ingestCall += 1;
			const text =
				ingestCall === 1
					? 'Part one covers wholesale shipping.'
					: 'Part two covers USD and EUR FX settlements.';
			return {
				kind: 'document' as const,
				html: `<section data-speaker="S1" data-start="0" data-end="4"><time>00:00:00</time> ${text}</section>`,
				images: [],
				meta: { stats: { pages: null, bytes: 3, cpuMs: 0, wallMs: 0 } }
			};
		})
});

layer(
	sharedWorkspace({
		now: '2026-10-01T02:00:00Z',
		ports: Layer.merge(model.ports, convert),
		host: webSearch
	}),
	{ excludeTestServices: true }
)('hq features', (it) => {
	it.effect('researches a new lead on a workspace with no products or workspace settings', () =>
		Effect.gen(function* () {
			model.prompts.length = 0;
			answerPrompt = () => ({
				findings: 'Repairs harbour cranes [1].',
				use_cases: ['Maintenance log: One record per crane [1].'],
				angle: 'Less downtime.',
				sources: [{ url: 'https://cranes.example.com', title: 'Crane Works' }]
			});
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const created = yield* admin.create.companies([
				{ name: 'Crane Works', website: 'https://cranes.example.com' }
			]);
			const id = committed(created).of('companies').id;
			yield* t.run_due();
			expect(model.prompts).toHaveLength(1);
			expect(model.prompts[0]).toContain('Research Crane Works (https://cranes.example.com)');
			const row = (yield* admin.query.companies({ name: 'default', where: { id: { eq: id } } }))
				.rows[0];
			expect(row).toMatchObject({
				research_error: null,
				use_cases: ['Maintenance log: One record per crane [1].']
			});
			expect(row?.['researched_at']).not.toBeNull();
			expect(String(row?.['research'])).toBe(
				'## Company research\n\nRepairs harbour cranes [1].\n\n## References\n\n[1] [Crane Works](https://cranes.example.com)'
			);
		})
	);

	it.effect(
		'supports multiple recordings per meeting with isolated speakers and auto-writes minutes',
		() =>
			Effect.gen(function* () {
				model.prompts.length = 0;
				ingestCall = 0;
				answerPrompt = (prompt) =>
					prompt.includes('From the transcript below')
						? {
								summary: '- Covered FX volume and onboarding timeline.',
								decisions: ['Proceed with FX account review'],
								requirements: ['Settle suppliers in USD and EUR'],
								actions: []
							}
						: null;
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const [u1, u2] = yield* Effect.all([
					admin.upload('meeting_recordings.audio', {
						name: 'part1.m4a',
						mime: 'audio/mp4',
						bytes: new Uint8Array([1, 2])
					}),
					admin.upload('meeting_recordings.audio', {
						name: 'part2.m4a',
						mime: 'audio/mp4',
						bytes: new Uint8Array([3, 4])
					})
				]);
				if (u1.kind !== 'committed' || u2.kind !== 'committed') throw new Error('upload failed');
				const created = yield* admin.create.activities([
					{
						kind: 'meeting',
						subject: 'Multi-part call',
						occurred_at: Instant.make('2026-10-01T02:00:00Z')
					}
				]);
				const meetingId = committed(created).of('activities').id;

				const recs = yield* admin.create.meeting_recordings([
					{ meeting: meetingId, title: 'Part 1', audio: u1.output },
					{ meeting: meetingId, title: 'Part 2', audio: u2.output }
				]);
				expect(recs.kind).toBe('committed');
				yield* t.run_due();

				const recRows = (yield* admin.query.meeting_recordings({
					name: 'default',
					where: { meeting: { eq: meetingId } }
				})).rows;
				expect(recRows).toHaveLength(2);
				expect(recRows.every((r) => r['transcription'] === 'done')).toBe(true);
				const speakersShape = Schema.Array(Schema.Struct({ label: Schema.String }));
				for (const row of recRows) {
					const parsedSpeakers = Schema.decodeUnknownSync(speakersShape)(row['speakers']);
					expect(parsedSpeakers).toHaveLength(1);
					expect(parsedSpeakers[0]?.label).toBe('S1');
				}

				const notesRuns = yield* runRows(t, 'meeting_notes');
				expect(notesRuns.length).toBeGreaterThanOrEqual(1);
				expect(model.prompts.at(-1)).toContain('wholesale shipping');
				expect(model.prompts.at(-1)).toContain('USD and EUR FX settlements');
				const actRow = (yield* admin.query.activities({
					name: 'row',
					where: { id: { eq: meetingId } }
				})).rows[0];
				expect(String(actRow?.['notes'] ?? '')).toContain('Proceed with FX account review');
				expect(String(actRow?.['notes'] ?? '')).toContain(
					'## Requirements\n\n- Settle suppliers in USD and EUR'
				);
			})
	);

	it.effect('research_lead evaluates runtime products and workspace_settings', () =>
		Effect.gen(function* () {
			model.prompts.length = 0;
			answerPrompt = () => ({
				findings: 'Pacific Wholesale moves bulk goods across borders [1].',
				use_cases: ['FX & Cross-Border Payments: Large USD/CNY supplier settlements [1].'],
				angle: 'Focus on FX spread savings.',
				sources: [{ url: 'https://pacific.example.com', title: 'Pacific Wholesale' }]
			});
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.transaction([
				admin.create.workspace_settings([
					{
						seller_name: 'Example Payments',
						offering_summary: 'Global business accounts, FX and cross-border payments.',
						research_focus: 'Check cross-border trade volume and foreign currency exposure.'
					}
				]),
				admin.create.products([
					{
						name: 'FX & Cross-Border Payments',
						category: 'Treasury & FX',
						summary: 'Multi-currency conversions and international wires.',
						fit_criteria:
							'Ideal for wholesale trading companies moving large quantities of goods across borders.'
					}
				])
			]);
			const comp = yield* admin.create.companies([{ name: 'Pacific Wholesale' }]);
			const companyId = committed(comp).of('companies').id;

			yield* t.run_due();

			const updated = (yield* admin.query.companies({
				name: 'default',
				where: { id: { eq: companyId } }
			})).rows[0];
			expect(updated?.['research_error']).toBeNull();
			expect(model.prompts[0]).toContain('Example Payments');
			expect(model.prompts[0]).toContain('FX & Cross-Border Payments');
			expect(model.prompts[0]).toContain('wholesale trading companies');
			expect(String(updated?.['research'] ?? '')).toContain('Pacific Wholesale moves bulk goods');
			expect(updated?.['use_cases']).toEqual([
				'FX & Cross-Border Payments: Large USD/CNY supplier settlements [1].'
			]);
		})
	);

	it.effect(
		'sweeps unresearched companies and extracts customer profile via update_requirements',
		() =>
			Effect.gen(function* () {
				model.prompts.length = 0;
				answerPrompt = (prompt) => {
					if (prompt.includes('Unresearched Co') && prompt.includes('Offering summary')) {
						return {
							findings: 'Unresearched Co imports electronics across ASEAN [1].',
							use_cases: ['FX & Cross-Border Payments: Multi-currency supplier wires [1].'],
							angle: 'Focus on FX savings.',
							sources: [{ url: 'https://delta.example.com', title: 'Unresearched Co' }]
						};
					}
					if (prompt.includes('business nature or industry')) {
						return {
							industry: 'Electronics wholesale',
							description: 'Imports and distributes electronics across ASEAN.',
							preferences: [
								{ topic: 'Currency', preference: 'Settles in USD and SGD', sources: [] }
							]
						};
					}
					return {
						findings: 'Researched [1].',
						use_cases: [],
						angle: '',
						sources: [{ url: 'https://example.com', title: 'Example' }]
					};
				};
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const two = yield* admin.create.companies([
					{ name: 'Already Researched Co' },
					{ name: 'Unresearched Co' }
				]);
				if (two.kind !== 'committed') throw new Error('create failed');
				const alreadyId = recordAt(
					two.records.filter((record) => record.model === 'companies'),
					0
				).id;
				const unresearchedId = recordAt(
					two.records.filter((record) => record.model === 'companies'),
					1
				).id;
				yield* t.run_due();

				const unresearched = yield* t.target('companies', unresearchedId);
				const already = yield* t.target('companies', alreadyId);
				yield* admin.transaction([
					admin.update.companies([
						{
							target: already,
							set: { research: 'Existing', researched_at: Instant.make('2026-09-01T00:00:00Z') }
						},
						{
							target: unresearched,
							set: { research: null, researched_at: null, profiled_at: null, industry: null }
						}
					]),
					admin.create.activities([
						{
							kind: 'note',
							subject: 'FX needs',
							company: unresearchedId,
							detail: 'Settles in USD and SGD.'
						}
					])
				]);
				yield* t.run_due();
				t.clock.advance('10min');
				yield* t.run_due();
				const refreshed = (yield* admin.query.companies({
					name: 'default',
					where: { id: { eq: unresearchedId } }
				})).rows[0];
				expect(refreshed?.['profiled_at']).not.toBeNull();
				expect(refreshed?.['industry']).toBe('Electronics wholesale');

				// Sweep `{}` picks up unresearched company once, then becomes a no-op when all are researched.
				yield* admin.run('research_lead', {}, JobResult);
				yield* t.run_due();
				const afterSweep = (yield* admin.query.companies({
					name: 'default',
					where: { id: { eq: unresearchedId } }
				})).rows[0];
				expect(afterSweep?.['researched_at']).not.toBeNull();

				const beforeNoop = model.prompts.length;
				yield* admin.run('research_lead', {}, JobResult);
				yield* t.run_due();
				expect(model.prompts.length).toBe(beforeNoop);
			})
	);

	it.effect(
		'runs exactly one infer call per lead across research, projects and outreach, and never re-researches unless manually triggered for that specific company',
		() =>
			Effect.gen(function* () {
				model.prompts.length = 0;
				let runCount = 0;
				answerPrompt = () => {
					runCount += 1;
					return {
						findings: `### Company research\nV${runCount} operates regional vessels [1].\n\n### PIC research\nDirector oversees fleet ops [1].`,
						use_cases: ['FX & Cross-Border Payments: Multi-currency port settlements [1].'],
						angle: 'Lead with FX savings on bunker settlements.',
						sources: [{ url: 'https://vessel.example.com', title: 'Vessel Co' }],
						pic_seniority: 'owner',
						projects: [
							'Automate USD/SGD bunker payment rails',
							'Multi-currency port disbursement cards'
						],
						outreach: {
							subject: 'Cutting FX spread on Vessel Co settlements',
							body: 'Hi Alex, saw your regional fleet expansion.'
						}
					};
				};
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const settingsRow = (yield* admin.query.workspace_settings({ name: 'default', limit: 1 }))
					.rows[0];
				if (settingsRow === undefined) throw new Error('Missing workspace_settings');
				yield* admin.update.workspace_settings([
					{
						target: yield* t.target('workspace_settings', settingsRow.id),
						set: { projects_prompt: 'Propose 2–3 FX/payment projects.' }
					}
				]);
				const created = yield* admin.create.companies([
					{
						name: 'Vessel Co',
						contacts: [
							{
								full_name: 'Alex Tan',
								job_title: 'Managing Director',
								email: 'alex@vessel.example.com',
								is_primary: true
							}
						]
					}
				]);
				const companyId = committed(created).of('companies').id;
				yield* t.run_due();

				expect(model.prompts).toHaveLength(1);
				const [companyRow] = (yield* admin.query.companies({
					name: 'default',
					where: { id: { eq: companyId } }
				})).rows;
				expect(companyRow?.['researched_at']).not.toBeNull();
				expect(String(companyRow?.['research'] ?? '')).toContain('V1 operates regional vessels');
				expect(
					(yield* admin.query.potential_projects({
						name: 'row',
						where: { company: { eq: companyId } }
					})).rows
				).toHaveLength(2);
				expect(
					(yield* admin.query.tasks({ name: 'due', where: { company: { eq: companyId } } })).rows
				).toHaveLength(1);

				yield* admin.run('research_lead', {}, JobResult);
				yield* admin.run('research_lead', { companies: [companyId], force: true }, JobResult);
				expect((yield* Effect.flip(t.run_due())).runs).toMatchObject([
					{ automation: 'research_lead' }
				]);
				expect(model.prompts).toHaveLength(1);

				yield* admin.run('research_lead', { company: companyId, force: true }, JobResult);
				yield* t.run_due();
				expect(model.prompts).toHaveLength(2);
			})
	);
});
