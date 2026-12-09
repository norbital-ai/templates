<script lang="ts">
	/**
	 * Speaker identification for one recording, entirely in this browser: the recording audio is decoded here
	 * and each separated voice embedded (`voice.ts`) with the page's one voice model. Clear matches are assigned
	 * automatically; weaker matches are offered for a person to tag. Tagged voices are saved only with recorded consent.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Effect, Option, Scope, Stream } from 'effect';
	import { watch } from '@norbital-ai/ui/behaviors';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import { Button, RunStatus, use_act } from '@norbital-ai/ui';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		decodeRecording,
		embedSpeakers,
		recognise,
		suggest,
		type Segment,
		type VoiceModel
	} from './voice.js';

	let {
		ctx,
		audio,
		segments,
		speakers: rows,
		known,
		knownComplete,
		voiceModel,
		labelMap = new Map()
	}: {
		ctx: PageContext;
		audio: FileRef | null | undefined;
		segments: readonly Segment[] | null | undefined;
		/** This recording's separated speakers, as the meeting page reads them for all its recordings. */
		speakers: readonly {
			readonly id: Id<'meeting_speakers'>;
			readonly label: string;
			readonly voice_enrolled_at: string | null;
			readonly revision: number;
			readonly contact: {
				readonly id: Id<'contacts'>;
				readonly full_name: string;
				readonly voice_consent_at: string | null;
			} | null;
		}[];
		/** The consenting voice profiles compared: the customer's contacts, or the workspace's without one. */
		known: readonly {
			readonly id: Id<'contacts'>;
			readonly name: string;
			readonly embedding: readonly number[];
		}[];
		/** Every consenting profile is in `known`; otherwise a match is only suggested, never assigned. */
		knownComplete: boolean;
		voiceModel: VoiceModel;
		labelMap?: ReadonlyMap<string, string>;
	} = $props();
	const t = ctx.t;

	type AnalysisState =
		| { readonly status: 'idle' }
		| { readonly status: 'analysing' }
		| { readonly status: 'ready'; readonly embeddings: Record<string, number[]> }
		| { readonly status: 'error'; readonly message: string };

	type EnrollmentState =
		| { readonly status: 'idle' }
		| { readonly status: 'saving'; readonly speakerId: Id<'meeting_speakers'> }
		| {
				readonly status: 'running';
				readonly speakerId: Id<'meeting_speakers'>;
				readonly runId: string;
		  }
		| { readonly status: 'done'; readonly runId: string }
		| { readonly status: 'error'; readonly message: string; readonly runId: string | null };

	let analysis = $state.raw<AnalysisState>({ status: 'idle' });
	let enrollment = $state<EnrollmentState>({ status: 'idle' });
	const enrollmentBusy = $derived(
		enrollment.status === 'saving' || enrollment.status === 'running'
	);
	const voiceRun = $derived(
		enrollment.status === 'running' || enrollment.status === 'done'
			? enrollment.runId
			: enrollment.status === 'error'
				? enrollment.runId
				: null
	);
	const attempted = new Set<string>();
	const act = use_act(ctx);
	let owner = $state.raw<Scope.Scope | undefined>(undefined);
	const lifetime = attach(() =>
		Effect.gen(function* () {
			owner = yield* Scope.Scope;
			yield* Effect.never;
		}).pipe(Effect.ensuring(Effect.sync(() => (owner = undefined))))
	);

	const analyse = () => {
		const scope = owner;
		if (
			scope === undefined ||
			audio == null ||
			analysis.status === 'analysing' ||
			analysis.status === 'ready'
		)
			return;
		analysis = { status: 'analysing' };
		const segs: readonly Segment[] = segments ?? [];
		fork(
			Effect.gen(function* () {
				const decoded = yield* ctx.file_bytes(audio).pipe(Effect.flatMap(decodeRecording));
				const embedded = yield* voiceModel((session) => embedSpeakers(session, decoded, segs));
				analysis = { status: 'ready', embeddings: embedded };
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						analysis = { status: 'error', message: error.message };
					})
				),
				Effect.onInterrupt(() =>
					Effect.sync(() => {
						if (analysis.status === 'analysing') analysis = { status: 'idle' };
					})
				),
				Effect.forkIn(scope)
			)
		);
	};

	watch(
		() => owner !== undefined && rows.some((s) => s.contact != null || known.length > 0),
		(worth) => {
			if (worth) analyse();
		}
	);

	type Speaker = (typeof rows)[number];
	type Profile = {
		id: Id<'contacts'>;
	};
	const save = (speaker: Speaker, contact: Profile, automatic: boolean, consent = false) => {
		const scope = owner;
		if (scope === undefined || analysis.status !== 'ready' || enrollmentBusy) return;
		const voice = analysis.embeddings[speaker.label];
		if (voice === undefined) return;
		enrollment = { status: 'saving', speakerId: speaker.id };
		attempted.add(`${speaker.id}:${speaker.contact?.id ?? ''}`);
		fork(
			Effect.gen(function* () {
				const handle = ctx.run('meeting_speakers_save_voice', {
					meeting_speakers: [speaker.id],
					contact: contact.id,
					embedding: voice,
					automatic,
					consent
				});
				yield* handle;
				enrollment = { status: 'running', speakerId: speaker.id, runId: handle.id };
				const finished = yield* ctx
					.runs('meeting_speakers_save_voice', { where: { id: { eq: handle.id } }, limit: 1 })
					.pipe(
						Stream.map((page) => page.rows[0]),
						Stream.filter(
							(row) => row !== undefined && row.status !== 'queued' && row.status !== 'running'
						),
						Stream.runHead
					);
				const row = Option.getOrUndefined(finished);
				if (row?.status === 'succeeded') {
					enrollment = { status: 'done', runId: handle.id };
				} else {
					const message =
						row === undefined
							? 'Run unavailable'
							: row.detail === 'summary'
								? (row.error?.code ?? row.status)
								: (row.error?.message ?? row.error?.code ?? row.status);
					enrollment = {
						status: 'error',
						message,
						runId: handle.id
					};
				}
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						enrollment = {
							status: 'error',
							message: error.message,
							runId: enrollment.status === 'running' ? enrollment.runId : null
						};
					})
				),
				Effect.onInterrupt(() =>
					Effect.sync(() => {
						if (enrollment.status === 'saving' || enrollment.status === 'running') {
							enrollment = { status: 'idle' };
						}
					})
				),
				Effect.forkIn(scope)
			)
		);
	};
	const taken = $derived(new Set(rows.flatMap((s) => (s.contact == null ? [] : [s.contact.id]))));
	watch(
		() => ({ owner, analysis, rows, known, enrollmentBusy }),
		() => {
			if (owner === undefined || analysis.status !== 'ready' || enrollmentBusy) return;
			for (const speaker of rows) {
				if (
					speaker.voice_enrolled_at != null ||
					attempted.has(`${speaker.id}:${speaker.contact?.id ?? ''}`)
				)
					continue;
				const voice = analysis.embeddings[speaker.label];
				if (voice === undefined) continue;
				if (speaker.contact?.voice_consent_at != null) {
					save(speaker, speaker.contact, false);
					return;
				}
				if (speaker.contact != null || !knownComplete) continue;
				const match = recognise(voice, known);
				if (match !== null && !taken.has(match.id)) {
					save(speaker, match, true);
					return;
				}
			}
		}
	);
</script>

<div class="contents" {@attach lifetime}>
	<Stack gap="xs">
		<Inline align="center" justify="between">
			<span class="text-xs font-medium text-muted-foreground">{t('voice.title')}</span>
			{#if analysis.status !== 'ready' && audio != null}
				<Button variant="outline" disabled={analysis.status === 'analysing'} onclick={analyse}>
					{t('voice.analyse')}
				</Button>
			{/if}
		</Inline>
		{#if analysis.status === 'analysing'}<p class="text-meta" role="status">
				{t('voice.analysing')}
			</p>{/if}
		{#if voiceRun !== null}
			<RunStatus
				{ctx}
				automation="meeting_speakers_save_voice"
				run={voiceRun}
				title={t('voice.enrol')}
			/>
		{/if}
		{#if analysis.status === 'error'}<p role="alert" class="text-sm text-destructive">
				{t('voice.failed')}: {analysis.message}
			</p>{/if}
		{#if enrollment.status === 'error'}<p role="alert" class="text-sm text-destructive">
				{t('voice.failed')}: {enrollment.message}
			</p>{/if}
		{#if analysis.status === 'ready'}
			{#each rows as speaker (speaker.id)}
				{@const voice = analysis.embeddings[speaker.label]}
				{@const pretty = labelMap.get(speaker.label) ?? speaker.label}
				{#if speaker.contact == null}
					{@const match =
						voice === undefined
							? null
							: suggest(
									voice,
									known.filter((p) => !taken.has(p.id))
								)}
					{#if match !== null}
						<Cluster gap="sm" align="center">
							<span class="text-sm">{pretty}</span>
							<Button
								disabled={enrollmentBusy || act.pending}
								onclick={() =>
									act.run(
										ctx.act({
											'meeting_speakers.update': [
												{
													target: { id: speaker.id, revision: speaker.revision },
													set: { contact: match.id }
												}
											]
										})
									)}
							>
								{t('voice.suggest', { name: match.name })}
							</Button>
							<span class="text-meta">
								{t('voice.match', {
									score: new Intl.NumberFormat(ctx.locale, { style: 'percent' }).format(match.score)
								})}
							</span>
						</Cluster>
					{/if}
				{:else if speaker.voice_enrolled_at == null && speaker.contact.full_name}
					{@const contact = speaker.contact}
					{@const name = contact.full_name}
					<Cluster gap="sm" align="center">
						<span class="text-sm">{pretty}</span>
						{#if voice !== undefined}
							<Button
								variant="outline"
								disabled={enrollmentBusy}
								onclick={() => save(speaker, contact, false, true)}
							>
								{t('voice.enrol', { name })}
							</Button>
						{/if}
					</Cluster>
				{/if}
			{/each}
		{/if}
	</Stack>
</div>
