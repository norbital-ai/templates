<script lang="ts">
	/**
	 * Opens a WYSIWYG document preview sheet for one dynamic `template_documents` key and company:
	 * immediately shows the formatted A4 preview (`DocumentPaper`) and renders the PDF preview when requested,
	 * with Send, Download PDF, Upload signed copy, and View signed copy controls.
	 */
	import { Effect } from 'effect';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { create_disclosure, watch } from '@norbital-ai/ui/behaviors';
	import { async_action } from '@norbital-ai/ui/effect';
	import {
		Button,
		download_blob,
		EmptyState,
		PdfPreview,
		RecordShell,
		RunStatus,
		Sheet,
		Show,
		Spinner,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Scroll, Stack } from '@norbital-ai/ui/layout';
	import DocumentPaper from './DocumentPaper.svelte';
	import { documentForPdf } from './document-layout.js';
	import { documentRead, preview, render, termsKey } from './documents.js';

	let {
		ctx,
		company,
		templateKey,
		open,
		on_open_change,
		project
	}: {
		ctx: PageContext;
		company: Id<'companies'>;
		templateKey: string | null;
		open: boolean;
		on_open_change: (open: boolean) => void;
		project?: Id<'projects'>;
	} = $props();

	const t = ctx.t;
	const day = ctx.clock('day');
	const data = $derived(
		open && templateKey !== null
			? ctx.query(documentRead(templateKey, company, project ?? null))
			: null
	);
	const current = $derived(
		data?.current === undefined ? undefined : preview(data.current, day.today)
	);
	const name = $derived(current?.template?.title ?? '');
	const latest = $derived(
		open && templateKey !== null
			? ctx.query({
					signed_documents: {
						where: {
							company: { eq: company },
							template_version: { is: { key: { eq: templateKey } } },
							...(project ? { project: { eq: project } } : {})
						},
						fields: ['signed_on', 'signed_copy', 'terms'],
						order_by: { signed_on: 'desc' },
						limit: 1,
						signed_by: { fields: ['full_name'] },
						template_version: { fields: ['key', 'body'] }
					}
				})
			: null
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
	let run = $state<string | null>(null);
	const act = use_act(ctx);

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

	const pdfAction = async_action(
		({
			mode,
			body,
			sig,
			title
		}: {
			readonly mode: 'preview' | 'download';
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
				if (mode === 'download') {
					download_blob(bytes, { name: `${title || 'document'}.pdf`, mime: 'application/pdf' });
					return { kind: 'downloaded' as const };
				}
				return { kind: 'preview' as const, bytes };
			})
	);

	const pdfBusy = $derived(pdfAction.phase.status === 'running');
	const pdfBytes = $derived(
		pdfAction.phase.status === 'succeeded' && pdfAction.phase.value.kind === 'preview'
			? pdfAction.phase.value.bytes
			: null
	);
	const pdfError = $derived(pdfAction.phase.status === 'failed' ? pdfAction.phase.error : null);

	function renderPdfPreview() {
		if (shown === undefined) return;
		pdfAction.run({ mode: 'preview', body: shown, sig: signature, title: name });
	}

	function download() {
		if (pdfBytes !== null) {
			download_blob(pdfBytes, {
				name: `${name || 'document'}.pdf`,
				mime: 'application/pdf'
			});
			return;
		}
		if (shown === undefined) return;
		pdfAction.run({ mode: 'download', body: shown, sig: signature, title: name });
	}

	const send = () => {
		const contact = current?.contact;
		if (templateKey === null || contact === undefined) return;
		const handle = ctx.run('send_message', {
			contact: contact.id,
			template: templateKey,
			...(project ? { project } : {})
		});
		run = handle.id;
		act.run(handle);
	};

	watch([() => open, () => company, () => templateKey, () => project], ([isOpen]) => {
		viewing = 'current';
		run = null;
		pdfAction.reset();
		if (!isOpen) uploadSheet.hide();
	});
</script>

<Sheet {open} {on_open_change} title={name || t('customer.documents')}>
	<Scroll name="document-preview" size="fill" inset>
		<Stack gap="md">
			<Cluster gap="sm" align="center">
				<Button disabled={!sendable} onclick={send}>
					{t('documents.send', { name: current?.contact?.full_name ?? '' })}
				</Button>
				<Button variant="outline" disabled={shown === undefined || pdfBusy} onclick={download}>
					{t('documents.download')}
				</Button>
				<Button
					variant="outline"
					disabled={shown === undefined || pdfBusy}
					onclick={() => (pdfBytes !== null ? pdfAction.reset() : renderPdfPreview())}
				>
					{#if pdfBusy}<Spinner class="mr-1.5 size-3.5" />{/if}
					{pdfBytes !== null ? t('documents.view_wysiwyg') : t('documents.render_pdf')}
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

			{#if pdfError !== null}<p role="alert" class="text-sm text-destructive">
					{pdfError}
				</p>{/if}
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
							onclick={() => {
								viewing = viewing === 'signed' ? 'current' : 'signed';
								pdfAction.reset();
							}}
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
				<EmptyState variant="inset" title={t('documents.preview_loading')} />
			{:else if pdfBytes !== null}
				<PdfPreview
					bytes={pdfBytes}
					title={name || 'PDF preview'}
					filename={`${name || 'document'}.pdf`}
					height="72vh"
				/>
			{:else}
				<DocumentPaper
					body={shown}
					title={name}
					signature={signature ? ctx.file_url(signature) : undefined}
					signaturesLabel={t('component.signatures')}
				/>
			{/if}
		</Stack>
	</Scroll>
</Sheet>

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
