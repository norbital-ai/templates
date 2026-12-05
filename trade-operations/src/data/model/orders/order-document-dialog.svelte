<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { attach } from '@norbital-ai/ui/effect';
	import { type Id } from '@norbital-ai/fuselage';
	import { Button, Checkbox, Dialog, Label } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import OrderPdfViewer from './order-pdf-viewer.svelte';
	import { DocumentUnavailable } from '../../../lib/order-document.js';
	import { orderPdf } from './order-pdf.js';

	let {
		order,
		on_close,
		ctx
	}: {
		order: Id<'orders'>;
		on_close: () => void;
		ctx: PageContext;
	} = $props();

	type DialogState =
		| { readonly status: 'loading' }
		| {
				readonly status: 'ready';
				readonly title: string;
				readonly url: string;
				readonly name: string;
		  }
		| { readonly status: 'error'; readonly message: string };

	let dialogState = $state<DialogState>({ status: 'loading' });
	let stampAvailable = $state(false);
	// sales documents are stamped unless a clean copy is asked for
	let includeStamp = $state(true);
	const loadPdf = attach(() => {
		const stamp = includeStamp;
		return Effect.gen(function* () {
			dialogState = { status: 'loading' };
			const { document, bytes } = yield* orderPdf(ctx, order, stamp);
			stampAvailable = document.stamp != null;
			const url = yield* Effect.acquireRelease(
				Effect.sync(() => URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))),
				(url) => Effect.sync(() => URL.revokeObjectURL(url))
			);
			dialogState = { status: 'ready', title: document.title, url, name: document.filename };
			yield* Effect.never;
		}).pipe(
			Effect.catch((cause) =>
				Effect.sync(() => {
					dialogState = {
						status: 'error',
						message:
							cause instanceof DocumentUnavailable &&
							cause.message === 'errors.document_layout_unpublished'
								? ctx.t('errors.document_layout_unpublished')
								: ctx.t('component.document_unavailable')
					};
				})
			)
		);
	});
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Dialog.Content class="max-w-4xl">
		<Dialog.Title>{ctx.t('component.preview_document')}</Dialog.Title>
		<div {@attach loadPdf}>
			<Stack gap="md">
				{#if stampAvailable}
					<Inline gap="sm" align="center">
						<Checkbox id="include-company-stamp" bind:checked={includeStamp} />
						<Label for="include-company-stamp">{ctx.t('component.include_company_stamp')}</Label>
					</Inline>
				{/if}
				{#if dialogState.status === 'ready'}
					<Stack gap="md">
						<OrderPdfViewer {ctx} url={dialogState.url} title={dialogState.title} />
						<Button href={dialogState.url} download={dialogState.name}>
							{ctx.t('component.export_pdf')}
						</Button>
					</Stack>
				{:else if dialogState.status === 'error'}
					<p role="alert">{dialogState.message}</p>
				{:else}
					<p role="status">{ctx.t('component.preparing_pdf')}</p>
				{/if}
			</Stack>
		</div>
	</Dialog.Content>
</Dialog.Root>
