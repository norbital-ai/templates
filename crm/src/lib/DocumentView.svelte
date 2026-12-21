<script lang="ts">
	/**
	 * One catalogue document of a company (or, with `project`, a job): its latest version filled with the current
	 * values, never stored, with the values it still needs. It reads as formatted paper, or as the PDF its signer gets;
	 * Send mails that PDF, and uploading the signed copy freezes the values it was signed on, one click away after.
	 */
	import { Effect } from 'effect';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { create_disclosure } from '@norbital-ai/ui/behaviors';
	import {
		Icon,
		Popover,
		Button,
		EmptyState,
		PdfPreview,
		RecordShell,
		RunStatus,
		Sheet,
		Show,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import DocumentPaper from './DocumentPaper.svelte';
	import { documentForPdf } from './document-layout.js';
	import { documentRead, preview, render, termsKey } from './documents.js';

	let {
		ctx,
		company,
		templateKey,
		project
	}: {
		ctx: PageContext;
		company: Id<'companies'>;
		templateKey: string;
		project?: Id<'projects'>;
	} = $props();
	const t = ctx.t;
	// the document is dated today and rolls over at midnight
	const day = ctx.clock('day');
	const data = $derived(ctx.query(documentRead(templateKey, company, project ?? null)));
	const current = $derived(
		data.current === undefined ? undefined : preview(data.current, day.today)
	);
	const name = $derived(current?.template?.title ?? '');
	const latest = $derived(
		ctx.query({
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
	);
	const signed = $derived(latest.current?.signed_documents.rows[0]);
	const frozen = $derived(
		signed?.template_version == null
			? undefined
			: {
					body: render(signed.template_version.body, signed.terms),
					key: termsKey(signed.template_version.id, signed.terms)
				}
	);
	const drifted = $derived(
		frozen !== undefined && current !== undefined && frozen.key !== current.key
	);
	const sendable = $derived(
		current?.template !== undefined && current.missing.length === 0 && !!current.contact?.email
	);

	let terms = $state<'current' | 'signed'>('current');
	let shownAs = $state<'paper' | 'pdf'>('paper');
	const body = $derived(terms === 'signed' && frozen ? frozen.body : current?.body);
	const signature = $derived(
		terms === 'signed'
			? null
			: (data.current?.agreement_settings.rows[0]?.provider_signature ?? null)
	);
	const pdf = $derived(
		body === undefined
			? null
			: Effect.gen(function* () {
					const image =
						signature === null
							? undefined
							: { mime: signature.mime, bytes: yield* ctx.file_bytes(signature) };
					return yield* ctx.preview_pdf({ markdown: documentForPdf(body, image) });
				})
	);

	const problem = $derived(
		current && current.missing.length > 0
			? t('documents.missing', { names: current.missing.join(', ') })
			: current && !current.contact?.email
				? t('documents.no_signer')
				: null
	);
	const uploadSheet = create_disclosure();
	const act = use_act(ctx);
	let run = $state<string | null>(null);
	const send = () => {
		const contact = current?.contact;
		if (contact === undefined) return;
		const handle = ctx.run('send_message', {
			contact: contact.id,
			template: templateKey,
			...(project ? { project } : {})
		});
		run = handle.id;
		act.run(handle);
	};
</script>

<Stack gap="md">
	<Cluster gap="sm" align="center">
		<Button
			disabled={!sendable || act.pending}
			{...problem ? { disabled_message: problem } : {}}
			onclick={send}
		>
			{t('documents.send', { name: current?.contact?.full_name ?? '' })}
		</Button>
		<Button
			variant="outline"
			disabled={pdf === null}
			onclick={() => (shownAs = shownAs === 'pdf' ? 'paper' : 'pdf')}
		>
			{t(shownAs === 'pdf' ? 'documents.view_paper' : 'documents.view_pdf')}
		</Button>
		<Button
			variant="outline"
			disabled={current?.template === undefined}
			onclick={() => uploadSheet.show()}
		>
			{t('documents.upload')}
		</Button>
		<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11" aria-live="polite">
			{#if run || signed || problem}
				<Popover.Root>
					<Popover.Trigger
						class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-muted-foreground"
						aria-label={problem ??
							t(signed ? 'documents.view_copy' : 'models.companies.fields.progress')}
						title={problem ??
							t(signed ? 'documents.view_copy' : 'models.companies.fields.progress')}
					>
						{#if problem}<Icon
								name="lucide:triangle-alert"
								class="size-4 text-tone-warning-text"
							/>{:else}<Icon
								name={signed ? 'lucide:file-check' : 'lucide:activity'}
								class="size-4"
							/>{/if}
					</Popover.Trigger>
					<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
						{#if problem}<p role="status">{problem}</p>{/if}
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
										onclick={() => (terms = terms === 'signed' ? 'current' : 'signed')}
									>
										{t(terms === 'signed' ? 'documents.view_current' : 'documents.view_terms')}
									</Button>
								</Cluster>
								{#if drifted}<p class="text-sm">{t('documents.drifted')}</p>{/if}
							</Stack>
						{/if}

						{#if run}<RunStatus {ctx} automation="send_message" {run} />{/if}
					</Popover.Content>
				</Popover.Root>
			{/if}
		</span>
	</Cluster>

	{#if data.error}
		<EmptyState
			variant="inset"
			tone="danger"
			title={t('documents.preview_failed')}
			hint={data.error.message}
		/>
	{:else if body === undefined}
		<EmptyState variant="inset" title={t('documents.preview_loading')} />
	{:else if shownAs === 'pdf'}
		<PdfPreview
			source={pdf}
			title={name}
			filename={`${name || t('models.template_documents.fields.kind.document')}.pdf`}
			height="72dvh"
		/>
	{:else}
		<DocumentPaper
			{body}
			title={name}
			signature={signature ? ctx.file_url(signature) : undefined}
			signaturesLabel={t('component.signatures')}
			signatureAlt={t('component.company_signature')}
		/>
	{/if}
</Stack>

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
