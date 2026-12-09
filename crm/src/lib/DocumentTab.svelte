<script lang="ts">
	/**
	 * A company's (or, with `project`, a job's) documents from the template catalogue as live previews: the latest
	 * version filled with the current values, never stored, with the values it still needs. Download renders the shown
	 * text to PDF for the viewer; Send renders it to PDF on the host and mails it to its signer; uploading the signed copy
	 * freezes the values it was signed on. The latest signed copy shows
	 * above the preview, with the terms it was signed on one click away.
	 */
	import { Effect } from 'effect';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { create_disclosure } from '@norbital-ai/ui/behaviors';
	import { async_action } from '@norbital-ai/ui/effect';
	import {
		Button,
		download_blob,
		EmptyState,
		RecordShell,
		RunStatus,
		Sheet,
		Show,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Scroll, Stack } from '@norbital-ai/ui/layout';
	import DocumentPaper from './DocumentPaper.svelte';
	import { documentForPdf } from './document-layout.js';
	import {
		documentRead,
		LATEST_VERSIONS,
		latestWhere,
		preview,
		render,
		termsKey
	} from './documents.js';

	let {
		ctx,
		company,
		project
	}: { ctx: PageContext; company: Id<'companies'>; project?: Id<'projects'> } = $props();
	const t = ctx.t;
	const versions = $derived(
		ctx.query({
			template_documents: {
				where: { kind: { eq: 'document' }, scope: { eq: project ? 'project' : 'company' } },
				aggregate: LATEST_VERSIONS
			}
		})
	);
	const latestVersions = $derived(latestWhere(versions.current?.template_documents.rows ?? []));
	const catalogue = $derived(
		latestVersions === null
			? null
			: ctx.query({
					template_documents: { where: latestVersions, fields: ['title', 'key', 'version'] }
				})
	);
	const templates = $derived(catalogue?.current?.template_documents.rows ?? []);
	let chosen = $state<string | null>(null);
	const key = $derived(chosen ?? templates[0]?.key ?? null);
	// the preview is dated today and rolls over at midnight
	const day = ctx.clock('day');
	const data = $derived(
		key === null ? null : ctx.query(documentRead(key, company, project ?? null))
	);
	const current = $derived(
		data?.current === undefined ? undefined : preview(data.current, day.today)
	);
	const name = $derived(current?.template?.title ?? '');
	const latest = $derived(
		key === null
			? null
			: ctx.query({
					signed_documents: {
						where: {
							company: { eq: company },
							template_version: { is: { key: { eq: key } } },
							...(project ? { project: { eq: project } } : {})
						},
						fields: ['signed_on', 'signed_copy', 'terms'],
						order_by: { signed_on: 'desc' },
						limit: 1,
						signed_by: { fields: ['full_name'] },
						template_version: { fields: ['key', 'body'] }
					}
				})
	);
	const signed = $derived(latest?.current?.signed_documents.rows[0]);
	const frozen = $derived(
		signed?.template_version == null
			? undefined
			: {
					body: render(signed.template_version.body, signed.terms),
					key: termsKey(signed.template_version.id, signed.terms)
				}
	);
	let viewing = $state<'current' | 'signed'>('current');
	const uploadSheet = create_disclosure();
	const shown = $derived(viewing === 'signed' && frozen ? frozen.body : current?.body);
	const signature = $derived(
		viewing === 'signed'
			? null
			: (data?.current?.agreement_settings.rows[0]?.provider_signature ?? null)
	);
	const drifted = $derived(
		frozen !== undefined && current !== undefined && frozen.key !== current.key
	);
	const sendable = $derived(
		current?.template !== undefined && current.missing.length === 0 && !!current.contact?.email
	);

	let run = $state<string | null>(null);
	const act = use_act(ctx);
	const downloadAction = async_action(
		({
			body,
			sig,
			title
		}: {
			readonly body: string;
			readonly sig: typeof signature;
			readonly title: string;
		}) =>
			Effect.gen(function* () {
				const image = sig
					? {
							mime: sig.mime,
							bytes: yield* ctx
								.file_bytes(sig)
								.pipe(Effect.mapError(() => t('documents.signature_unavailable')))
						}
					: undefined;
				const bytes = yield* ctx
					.preview_pdf({ markdown: documentForPdf(body, image) })
					.pipe(Effect.mapError((error) => error.message));
				download_blob(bytes, { name: `${title || 'document'}.pdf`, mime: 'application/pdf' });
			})
	);
	/** The shown text as a PDF, rendered for this viewer and saved by the browser; nothing is stored. */
	function download() {
		if (shown === undefined) return;
		downloadAction.run({ body: shown, sig: signature, title: name });
	}
	/** Renders the document to PDF on the host and mails it to its signer; the sender gets the PDF too. */
	const send = () => {
		const contact = current?.contact;
		if (key === null || contact === undefined) return;
		const handle = ctx.run('send_message', {
			contact: contact.id,
			template: key,
			...(project ? { project } : {})
		});
		run = handle.id;
		act.run(handle);
	};
</script>

<Scroll name="documents" size="fill" inset>
	<Stack gap="md">
		{#if templates.length === 0}
			<EmptyState variant="inset" title={t('documents.none')} />
		{:else}
			<Cluster gap="sm" align="center">
				{#each templates as template (template.key)}
					<Button
						variant={template.key === key ? 'default' : 'outline'}
						onclick={() => {
							chosen = template.key;
							viewing = 'current';
						}}
					>
						{template.title}
					</Button>
				{/each}
			</Cluster>
			<Cluster gap="sm" align="center">
				<Button disabled={!sendable} onclick={send}>
					{t('documents.send', { name: current?.contact?.full_name ?? '' })}
				</Button>
				<Button
					variant="outline"
					disabled={shown === undefined || downloadAction.phase.status === 'running'}
					onclick={download}
				>
					{t('documents.download')}
				</Button>
				<Button
					variant="outline"
					disabled={current?.template === undefined}
					onclick={() => uploadSheet.show()}
				>
					{t('documents.upload')}
				</Button>
				{#if run}<RunStatus {ctx} automation="send_message" {run} />{/if}
			</Cluster>
			{#if downloadAction.phase.status === 'failed'}
				<p role="alert" class="text-sm text-destructive">{downloadAction.phase.error}</p>
			{/if}
			{#if current && current.missing.length > 0}
				<p role="status" class="text-sm">
					{t('documents.missing', { names: current.missing.join(', ') })}
				</p>
			{:else if current && !current.contact?.email}
				<p role="status" class="text-sm">{t('documents.no_signer')}</p>
			{/if}
			{#if signed}
				<Stack gap="xs">
					<Cluster gap="sm" align="center">
						<span class="text-sm" role="status">
							{t('documents.signed_on')}
							<Show {ctx} kind={{ kind: 'date' }} value={signed.signed_on} />
							{#if signed.signed_by}{t('documents.signed_by', {
									name: signed.signed_by.full_name
								})}{/if}
						</span>
						<a
							href={ctx.file_url(signed.signed_copy)}
							target="_blank"
							rel="noopener noreferrer"
							class="text-sm underline"
						>
							{t('documents.view_copy')}
						</a>
						<Button
							variant="ghost"
							onclick={() => (viewing = viewing === 'signed' ? 'current' : 'signed')}
						>
							{t(viewing === 'signed' ? 'documents.view_current' : 'documents.view_terms')}
						</Button>
					</Cluster>
					{#if drifted}<p class="text-sm">{t('documents.drifted')}</p>{/if}
				</Stack>
			{/if}
			{#if data?.error}
				<p role="alert" class="text-sm text-destructive">{t('documents.preview_failed')}</p>
			{:else if shown === undefined}
				<p role="status" class="text-meta">{t('documents.preview_loading')}</p>
			{:else}
				<DocumentPaper
					body={shown}
					title={name}
					signature={signature ? ctx.file_url(signature) : undefined}
					signaturesLabel={t('component.signatures')}
				/>
			{/if}
		{/if}
	</Stack>
</Scroll>

<Sheet
	open={uploadSheet.open}
	on_open_change={uploadSheet.set_open}
	title={t('documents.upload_title', { name })}
>
	{#if uploadSheet.open && current?.template}
		<RecordShell
			{ctx}
			of="signed_documents"
			mode="create"
			values={{
				template_version: current.template.id,
				company,
				...(project ? { project } : {}),
				...(current.contact ? { signed_by: current.contact.id } : {})
			}}
			fields={['signed_copy', 'signed_on', 'signed_by']}
			on_done={(outcome) => {
				if (outcome.kind === 'committed' || outcome.kind === 'pending_approval') uploadSheet.hide();
			}}
		/>
	{/if}
</Sheet>
