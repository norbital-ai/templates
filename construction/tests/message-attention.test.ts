// The messages needing attention: a voice note that could not be heard, and an extraction that stopped, wait there until
// a person retries or ignores them; a message a person ignored stays ignored.
import { Effect, Layer } from 'effect';
import { fileURLToPath } from 'node:url';
import type { Where } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { Convert, Port } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { needsAttention, refile } from '../src/data/model/project_messages/attention.js';
import { queryTyped, recordOf, workspace as acquireWorkspace } from './test-runtime.js';

const root = fileURLToPath(new URL('..', import.meta.url));

it.effect('a voice note heard on a retry is routed and extracted for its project', () =>
	Effect.gen(function* () {
		let reachable = false;
		const t = yield* acquireWorkspace({
			root,
			now: '2026-06-15T06:00:00.000Z',
			ports: Layer.succeed(Convert, {
				targets: [],
				convert: () => Port.unavailable('convert'),
				ingest: () =>
					reachable
						? Effect.succeed({
								kind: 'document' as const,
								html: '<section data-speaker="S1" data-start="0" data-end="2"><time>00:00:00</time> SVN-02 slab poured.</section>',
								images: [],
								meta: { stats: { pages: null, bytes: 3, cpuMs: 0, wallMs: 0 } }
							})
						: Effect.fail(new FacilityFailure({ kind: 'upstream', message: 'No answer.' }))
			})
		});
		const admin = yield* t.as(t.admin);
		const recording = yield* admin.upload('project_messages.recording', {
			name: 'note.m4a',
			mime: 'audio/mp4',
			bytes: new Uint8Array([1, 2, 3])
		});
		if (recording.kind !== 'committed') throw new Error('Recording upload failed');
		const setup = yield* admin.act({
			'projects.create': [
				{ project_name: 'Synthetic Annex', project_number: 'SVN-01' },
				{ project_name: 'Synthetic Block', project_number: 'SVN-02' }
			],
			'project_messages.create': [
				{ subject: 'Voice note', recording: recording.output, transcription: 'pending' }
			]
		});
		if (setup.kind !== 'committed') throw new Error('Setup failed');
		const block = recordOf(setup.records, 'projects', 1).id;
		const message = recordOf(setup.records, 'project_messages').id;
		const read = (where: Where<'project_messages'>) =>
			queryTyped(admin, t.manifest, {
				project_messages: {
					where,
					fields: [
						'revision',
						'detail',
						'recording',
						'transcription',
						'transcription_error',
						'classification',
						'extraction_status',
						'project_id'
					],
					limit: 1
				}
			}).pipe(Effect.map(({ project_messages }) => project_messages.rows[0]));
		const waiting = read(needsAttention);

		yield* t.run_due();
		const unheard = yield* waiting;
		if (unheard === undefined) throw new Error('The unheard voice note is not waiting');
		expect(unheard).toMatchObject({
			id: message,
			transcription: 'failed',
			transcription_error: 'No answer.',
			classification: 'review',
			project_id: null
		});

		reachable = true;
		const again = refile(unheard);
		if (again === null) throw new Error('The unheard voice note cannot be retried');
		yield* admin.act({ 'project_messages.update': [{ target: unheard, set: again }] });
		yield* t.run_due();
		// heard, routed to the project it names, and handed on to extract that project's updates
		expect(yield* waiting).toBeUndefined();
		const heard = yield* read({ id: { eq: message } });
		if (heard === undefined) throw new Error('The voice note is gone');
		expect(heard).toMatchObject({
			detail: 'SVN-02 slab poured.',
			transcription: 'done',
			transcription_error: null,
			classification: 'useful',
			project_id: block,
			extraction_status: 'pending'
		});

		// the assistant extracting them never ends: past the hour the message waits again
		t.clock.advance('59min');
		yield* t.run_due();
		expect(yield* waiting).toBeUndefined();
		t.clock.advance('2min');
		yield* t.run_due();
		const failed = yield* waiting;
		if (failed === undefined) throw new Error('The stopped extraction is not waiting');
		expect(failed).toMatchObject({ id: message, extraction_status: 'failed' });
		expect(refile(failed)).toEqual({ classification: 'useful', extraction_status: 'pending' });
		// a person who wants none of it ignores it
		yield* admin.act({
			'project_messages.update': [{ target: failed, set: { classification: 'ignored' } }]
		});
		expect(yield* waiting).toBeUndefined();
	}).pipe(Effect.scoped)
);

it.effect(
	'a message a person ignored stays ignored when a classifier or the directory changes',
	() =>
		Effect.gen(function* () {
			const t = yield* acquireWorkspace({ root, now: '2026-06-15T06:00:00.000Z' });
			const admin = yield* t.as(t.admin);
			const account = yield* admin.act({
				'sys_integration.create': [{ integration: 'whatsapp', name: 'Site line', owner: null }]
			});
			if (account.kind !== 'committed') throw new Error('Account create failed');
			const line = recordOf(account.records, 'sys_integration');
			const setup = yield* admin.act({
				'projects.create': [{ project_name: 'Synthetic Block', project_number: 'SVN-02' }],
				'project_messages.create': [
					{
						subject: 'SVN-02 lunch order',
						handle: '6590001111@s.whatsapp.net',
						source_key: line.id,
						classification: 'review',
						classified_by: 'model',
						extraction_status: 'none'
					}
				]
			});
			if (setup.kind !== 'committed') throw new Error('Setup failed');
			yield* admin.act({
				'project_messages.update': [
					{
						target: recordOf(setup.records, 'project_messages'),
						set: { classification: 'ignored' }
					}
				]
			});
			const classification = queryTyped(admin, t.manifest, {
				project_messages: { fields: ['classification'], limit: 1 }
			}).pipe(Effect.map(({ project_messages }) => project_messages.rows[0]?.classification));
			expect(yield* classification).toBe('ignored');

			yield* admin.act({
				'sys_integration.update': [
					{
						target: line,
						set: { classifier: { enabled: true, guidance: 'Keep every site message.' } }
					}
				]
			});
			yield* t.run_due();
			expect(yield* classification).toBe('ignored');

			yield* admin.act({
				'contacts.create': [{ full_name: 'Synthetic Foreman', phone: '+65 9000 1111' }]
			});
			yield* t.run_due();
			expect(yield* classification).toBe('ignored');
		}).pipe(Effect.scoped)
);
