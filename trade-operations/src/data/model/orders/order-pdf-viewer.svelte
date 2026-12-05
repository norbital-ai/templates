<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button } from '@norbital-ai/ui';
	import { create_pagination } from '@norbital-ai/ui/behaviors';
	import { Bound, Center, Cluster, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { getAbortSignal, untrack } from 'svelte';
	import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
	import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

	type DocumentState =
		| { readonly status: 'loading' }
		| { readonly status: 'ready'; readonly pdf: PDFDocumentProxy }
		| { readonly status: 'failed' };
	type RenderState =
		| { readonly status: 'idle' }
		| { readonly status: 'rendering'; readonly page: number }
		| { readonly status: 'rendered'; readonly page: number }
		| { readonly status: 'failed' };

	let { url, title, ctx }: { url: string; title: string; ctx: PageContext } = $props();
	let docState = $state.raw<DocumentState>({ status: 'loading' });
	let renderState = $state<RenderState>({ status: 'idle' });
	let canvas = $state<HTMLCanvasElement>();
	let pageNumber = $state(1);

	const totalPages = $derived(docState.status === 'ready' ? docState.pdf.numPages : 1);
	const isFailed = $derived(docState.status === 'failed' || renderState.status === 'failed');
	const isPageRendered = $derived(
		renderState.status === 'rendered' && renderState.page === pageNumber
	);

	const pager = create_pagination({
		page: () => pageNumber,
		total_pages: () => totalPages,
		on_page_change: (next) => {
			pageNumber = next;
		},
		control: { id: 'order-pdf-viewer:page', label: untrack(() => title) }
	});

	$effect(() => {
		const signal = getAbortSignal();
		const source = url;
		pageNumber = 1;
		docState = { status: 'loading' };
		renderState = { status: 'idle' };
		let task: PDFDocumentLoadingTask | undefined;
		async function load() {
			const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
			if (signal.aborted) return;
			GlobalWorkerOptions.workerSrc = workerUrl;
			task = getDocument({ url: source, useWasm: false });
			const document = await task.promise;
			if (!signal.aborted) docState = { status: 'ready', pdf: document };
		}
		void load().catch((cause: unknown) => {
			if (!signal.aborted) {
				console.error('Failed to load order PDF preview', cause);
				docState = { status: 'failed' };
			}
		});
		return () => {
			void task?.destroy().catch((cause: unknown) => {
				console.error('Failed to destroy order PDF loading task', cause);
			});
		};
	});

	$effect(() => {
		const target = canvas;
		const loaded = docState;
		const number = pageNumber;
		if (!target || loaded.status !== 'ready') return;
		const document = loaded.pdf;
		const signal = getAbortSignal();
		renderState = { status: 'rendering', page: number };
		let task: RenderTask | undefined;
		async function render(target: HTMLCanvasElement, document: PDFDocumentProxy) {
			const page = await document.getPage(number);
			if (signal.aborted) return;
			const viewport = page.getViewport({ scale: 1.8 });
			target.width = Math.ceil(viewport.width);
			target.height = Math.ceil(viewport.height);
			task = page.render({ canvas: target, viewport });
			await task.promise;
			if (!signal.aborted) renderState = { status: 'rendered', page: number };
		}
		void render(target, document).catch((cause: unknown) => {
			if (!signal.aborted) {
				console.error('Failed to render order PDF page', cause);
				renderState = { status: 'failed' };
			}
		});
		return () => task?.cancel();
	});
</script>

{#if isFailed}
	<p role="alert">{ctx.t('component.pdf_preview_failed')}</p>
{:else}
	<Stack gap="sm">
		{#if totalPages > 1}
			<Cluster gap="sm" align="center">
				<Button variant="outline" disabled={!pager.has_previous} onclick={pager.previous}>
					{ctx.t('component.pdf_previous')}
				</Button>
				<span aria-live="polite">{pager.page} / {pager.pages}</span>
				<Button variant="outline" disabled={!pager.has_next} onclick={pager.next}>
					{ctx.t('component.pdf_next')}
				</Button>
			</Cluster>
		{/if}
		{#if !isPageRendered}
			<p role="status">{ctx.t('component.preparing_pdf')}</p>
		{/if}
		<Bound size="viewport">
			<Scroll name="order-pdf" size="fill" class="bg-surface-muted">
				{#key pageNumber}
					<Center>
						<canvas
							bind:this={canvas}
							role="img"
							aria-label={`${title} · ${pageNumber}`}
							class="block h-auto max-w-full"
							class:invisible={!isPageRendered}
						></canvas>
					</Center>
				{/key}
			</Scroll>
		</Bound>
	</Stack>
{/if}
