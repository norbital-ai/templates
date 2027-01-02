<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { type Id } from '@norbital-ai/fuselage';
	import { Alert, Badge, Button, Checkbox, Dialog, Icon, Label, PdfPreview } from '@norbital-ai/ui';
	import { Cluster, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		DocumentUnavailable,
		orderDocument,
		readDocuments,
		type DocumentAnswer,
		type OrderDocumentReaderCtx,
		type OrderPreviewMode
	} from '../order-document/order-document.js';
	import { buildZipArchive } from '../../service/zip/+service.js';
	import { orderPdf } from './order-pdf.js';

	let {
		orders,
		mode,
		on_close,
		ctx
	}: {
		orders: readonly Id<'orders'>[];
		mode: OrderPreviewMode;
		on_close: () => void;
		ctx: OrderDocumentReaderCtx;
	} = $props();

	/** What the single-order preview last printed: its name, and whether it can carry the company stamp. */
	let printed = $state.raw<{
		readonly title: string;
		readonly filename: string;
		readonly stampable: boolean;
	} | null>(null);
	// sales documents are stamped unless a clean copy is asked for
	let includeStamp = $state(true);
	/** In multi-order batch mode, optionally drill into one order's full PDF preview. */
	let inspectOrder = $state<Id<'orders'> | null>(null);
	const singleOrder = $derived<Id<'orders'> | null>(
		inspectOrder ?? (orders.length === 1 ? (orders[0] ?? null) : null)
	);
	const isBatch = $derived(orders.length > 1 && inspectOrder === null);
	const dialogTitle = $derived(
		isBatch
			? ctx.t(
					mode === 'quotation'
						? 'component.preview_quotations_batch'
						: 'component.preview_contracts_batch',
					{ count: orders.length }
				)
			: ctx.t(mode === 'quotation' ? 'component.preview_quotation' : 'component.preview_contract')
	);

	// ── Single-order live PDF preview ──
	const pdf = $derived.by(() => {
		const id = singleOrder;
		if (!id) return null;
		const previewMode = mode;
		const stamp = includeStamp;
		return Effect.gen(function* () {
			const { document, bytes } = yield* orderPdf(
				ctx,
				yield* readDocuments(ctx, [id]),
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

	// ── Multi-order batch download (single ZIP archive — never blocked by browser multi-download prompts) ──
	type BatchItem = {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly party: string;
		readonly ready: boolean;
		readonly stampable: boolean;
		readonly reason: string | null;
	};
	type BatchLoad =
		| { readonly kind: 'loading' }
		| { readonly kind: 'failed'; readonly message: string }
		| {
				readonly kind: 'ready';
				readonly answer: DocumentAnswer;
				readonly items: readonly BatchItem[];
		  };
	type DownloadState =
		| { readonly kind: 'idle' }
		| { readonly kind: 'generating'; readonly done: number; readonly total: number }
		| { readonly kind: 'failed'; readonly message: string };

	let batchLoad = $state.raw<BatchLoad>({ kind: 'loading' });
	let downloadState = $state.raw<DownloadState>({ kind: 'idle' });
	const day = ctx.clock('day');

	$effect(() => {
		if (!isBatch) return;
		const ids = [...orders];
		const previewMode = mode;
		let cancelled = false;
		batchLoad = { kind: 'loading' };
		downloadState = { kind: 'idle' };
		void Effect.runPromise(
			Effect.gen(function* () {
				const answer = yield* readDocuments(ctx, ids);
				const items: BatchItem[] = [];
				for (const id of ids) {
					const row = answer.orders.rows.find((candidate) => candidate.id === id);
					const check = yield* orderDocument(answer, id, previewMode).pipe(Effect.result);
					if (check._tag === 'Success') {
						items.push({
							id,
							number: row?.number ?? check.success.reference,
							party: row?.party?.name ?? '',
							ready: true,
							stampable: check.success.stamp != null,
							reason: null
						});
					} else {
						const raw = check.failure.message;
						items.push({
							id,
							number: row?.number ?? id,
							party: row?.party?.name ?? '',
							ready: false,
							stampable: false,
							reason:
								raw === 'errors.document_layout_unpublished'
									? ctx.t('errors.document_layout_unpublished')
									: ctx.t('component.document_unavailable')
						});
					}
				}
				return { answer, items };
			})
		).then(
			({ answer, items }) => {
				if (!cancelled) batchLoad = { kind: 'ready', answer, items };
			},
			(err) => {
				if (!cancelled) {
					batchLoad = {
						kind: 'failed',
						message: err instanceof Error ? err.message : ctx.t('component.document_unavailable')
					};
				}
			}
		);
		return () => {
			cancelled = true;
		};
	});

	const readyBatchItems = $derived(
		batchLoad.kind === 'ready' ? batchLoad.items.filter((item) => item.ready) : []
	);
	const batchStampable = $derived(
		batchLoad.kind === 'ready' && batchLoad.items.some((item) => item.stampable)
	);

	function triggerBlobDownload(bytes: Uint8Array, filename: string, mime: string) {
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		const url = URL.createObjectURL(new Blob([copy], { type: mime }));
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = filename;
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	async function downloadAllZip() {
		if (batchLoad.kind !== 'ready' || readyBatchItems.length === 0) return;
		const { answer } = batchLoad;
		const targets = readyBatchItems;
		const stamp = includeStamp;
		const previewMode = mode;
		downloadState = { kind: 'generating', done: 0, total: targets.length };
		try {
			const entries: { readonly name: string; readonly bytes: Uint8Array }[] = [];
			for (let i = 0; i < targets.length; i++) {
				const item = targets[i];
				if (!item) continue;
				const { document, bytes } = await Effect.runPromise(
					orderPdf(ctx, answer, item.id, stamp, previewMode)
				);
				entries.push({ name: document.filename, bytes });
				downloadState = { kind: 'generating', done: i + 1, total: targets.length };
			}
			const zip = buildZipArchive(entries);
			const prefix = previewMode === 'quotation' ? 'quotations' : 'contracts';
			triggerBlobDownload(zip, `${prefix}-${day.today}.zip`, 'application/zip');
			downloadState = { kind: 'idle' };
		} catch (err) {
			downloadState = {
				kind: 'failed',
				message: err instanceof Error ? err.message : ctx.t('component.document_unavailable')
			};
		}
	}
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Dialog.Content class={isBatch ? 'max-w-2xl' : 'max-w-4xl'}>
		<Dialog.Title>
			<Cluster align="center" gap="sm">
				{#if inspectOrder !== null && orders.length > 1}
					<Button variant="ghost" onclick={() => (inspectOrder = null)}>
						<Icon name="lucide:arrow-left" class="size-3.5" />
						{ctx.t('component.back_to_batch')}
					</Button>
				{/if}
				<span class="min-w-0 break-words">{dialogTitle}</span>
			</Cluster>
		</Dialog.Title>
		{#if isBatch}
			<Stack gap="md">
				{#if batchLoad.kind === 'loading'}
					<p class="text-sm text-muted-foreground">{ctx.t('dashboard.loading')}</p>
				{:else if batchLoad.kind === 'failed'}
					<Alert.Root variant="destructive" size="sm">
						<Alert.Description>{batchLoad.message}</Alert.Description>
					</Alert.Root>
				{:else}
					{#if batchStampable}
						<Inline gap="sm" align="center">
							<Checkbox id="include-company-stamp-batch" bind:checked={includeStamp} />
							<Label for="include-company-stamp-batch">
								{ctx.t('component.include_company_stamp')}
							</Label>
						</Inline>
					{/if}
					{#if downloadState.kind === 'failed'}
						<Alert.Root variant="destructive" size="sm">
							<Alert.Description>{downloadState.message}</Alert.Description>
						</Alert.Root>
					{/if}
					<Surface tone="card" padding="none" radius="control" class="max-h-80 overflow-y-auto">
						<ul class="divide-y divide-border text-sm">
							{#each batchLoad.items as item (item.id)}
								<li class="px-3 py-2">
									<Cluster align="center" justify="between" gap="sm">
										<div class="min-w-0 flex-1">
											<div class="font-medium tabular-nums">{item.number}</div>
											{#if item.party}
												<div class="truncate text-xs text-muted-foreground">{item.party}</div>
											{/if}
										</div>
										<Cluster align="center" gap="xs" class="min-w-0">
											{#if item.ready}
												<Badge variant="success">{ctx.t('component.batch_doc_ready')}</Badge>
												<Button
													variant="ghost"
													disabled={downloadState.kind === 'generating'}
													onclick={() => (inspectOrder = item.id)}
												>
													<Icon name="lucide:eye" class="size-3.5" />
													{ctx.t('component.preview_single')}
												</Button>
											{:else}
												<Badge variant="warning" class="whitespace-normal text-start">
													{item.reason}
												</Badge>
											{/if}
										</Cluster>
									</Cluster>
								</li>
							{/each}
						</ul>
					</Surface>
				{/if}
			</Stack>
			<Dialog.Footer>
				<Button variant="outline" disabled={downloadState.kind === 'generating'} onclick={on_close}>
					{ctx.t('cover.dialog.cancel')}
				</Button>
				<Button
					variant="brand"
					disabled={batchLoad.kind !== 'ready' ||
						readyBatchItems.length === 0 ||
						downloadState.kind === 'generating'}
					onclick={downloadAllZip}
				>
					<Icon name="lucide:download" class="size-3.5" />
					{downloadState.kind === 'generating'
						? ctx.t('component.batch_doc_generating', {
								done: downloadState.done,
								total: downloadState.total
							})
						: ctx.t('component.download_all_zip', { count: readyBatchItems.length })}
				</Button>
			</Dialog.Footer>
		{:else if pdf}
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
		{/if}
	</Dialog.Content>
</Dialog.Root>
