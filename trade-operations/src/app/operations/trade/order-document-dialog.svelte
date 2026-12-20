<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { type Id } from '@norbital-ai/fuselage';
	import { Checkbox, Dialog, Label, PdfPreview } from '@norbital-ai/ui';
	import { Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		DocumentUnavailable,
		documentRead,
		type OrderPreviewMode
	} from '../../../lib/order-document/order-document.js';
	import { orderPdf } from './order-pdf.js';

	let {
		order,
		mode,
		on_close,
		ctx
	}: {
		order: Id<'orders'>;
		mode: OrderPreviewMode;
		on_close: () => void;
		ctx: PageContext;
	} = $props();

	/** What the preview last printed: its name, and whether it can carry the company stamp. */
	let printed = $state.raw<{
		readonly title: string;
		readonly filename: string;
		readonly stampable: boolean;
	} | null>(null);
	// sales documents are stamped unless a clean copy is asked for
	let includeStamp = $state(true);
	const dialogTitle = $derived(
		ctx.t(mode === 'quotation' ? 'component.preview_quotation' : 'component.preview_contract')
	);
	const pdf = $derived.by(() => {
		const id = order;
		const previewMode = mode;
		const stamp = includeStamp;
		return Effect.gen(function* () {
			const { document, bytes } = yield* orderPdf(
				ctx,
				yield* ctx.query(documentRead([id])),
				id,
				stamp,
				previewMode
			);
			printed = {
				title: document.title,
				filename: document.filename,
				stampable: document.stamp != null
			};
			return bytes;
		}).pipe(
			Effect.mapError(
				(cause) =>
					new DocumentUnavailable({
						message:
							cause instanceof DocumentUnavailable &&
							cause.message === 'errors.document_layout_unpublished'
								? ctx.t('errors.document_layout_unpublished')
								: ctx.t('component.document_unavailable')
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
		<Dialog.Title>{dialogTitle}</Dialog.Title>
		<Stack gap="md">
			{#if printed?.stampable}
				<Inline gap="sm" align="center">
					<Checkbox id="include-company-stamp" bind:checked={includeStamp} />
					<Label for="include-company-stamp">{ctx.t('component.include_company_stamp')}</Label>
				</Inline>
			{/if}
			<PdfPreview
				source={pdf}
				height="70dvh"
				title={printed?.title ?? dialogTitle}
				filename={printed?.filename ?? 'document.pdf'}
			/>
		</Stack>
	</Dialog.Content>
</Dialog.Root>
