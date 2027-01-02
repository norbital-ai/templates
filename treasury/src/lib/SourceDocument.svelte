<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Combobox,
		Icon,
		Image,
		PdfPreview,
		Popover,
		Spinner,
		label,
		use_act
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Cover, Inline, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';
	import type { Printed } from '../service/documents/+service.js';
	import { readAgain, type ReadDocument } from './reading.js';

	type Source = {
		readonly id: string;
		readonly name: string;
		readonly body: FileRef | string;
		readonly printed: readonly Printed[] | null;
	};
	let {
		ctx,
		model,
		title,
		sources,
		reading,
		again,
		children
	}: {
		ctx: PageContext;
		model: string;
		title: string;
		sources: readonly Source[];
		reading: string | null;
		again: ReadDocument | null;
		children: Snippet;
	} = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	let at = $state<{ readonly source: string; readonly page: number | null } | null>(null);
	let pane = $state<0 | 1>(0);
	let citationsOpen = $state(false);
	const shown = $derived(sources.find((one) => one.id === at?.source) ?? sources[0]);
	const page = $derived(at?.page ?? null);
	const printed = $derived(
		(shown?.printed ?? []).map((one, index) => ({
			id: String(index),
			value: label(ctx, model, one.field),
			text: one.text,
			page: one.page ?? null
		}))
	);
</script>

{#snippet pick()}
	<Combobox
		aria-label={t('app.sections.evidence')}
		options={sources.map((one) => ({ value: one.id, label: one.name }))}
		value={shown?.id ?? null}
		on_change={(source) => {
			if (source !== null) at = { source, page: null };
		}}
	/>
{/snippet}

{#snippet read()}
	<Stack gap="md">
		<Cluster
			gap="xs"
			align="center"
			justify="between"
			class="min-h-8 pointer-coarse:min-h-9"
			role="status"
		>
			<Inline gap="sm" align="center" class="min-w-0">
				{#if reading === 'uploaded'}
					<Spinner class="size-3.5 shrink-0" />
					<span class="truncate text-sm">{t('app.reading.started')}</span>
				{:else if reading === 'failed'}
					<Icon name="lucide:triangle-alert" class="size-4 shrink-0 text-destructive" />
					<span class="truncate text-sm text-destructive">{t('app.reading.failed')}</span>
					{#if again}
						{@const document = again}
						<Button
							variant="outline"
							class="shrink-0"
							disabled={act.pending}
							onclick={() => readAgain(ctx, act, document)}
						>
							<Icon name="lucide:refresh-cw" class="size-4" />
							{t('app.reading.again')}
						</Button>
					{/if}
				{:else}
					<span class="truncate text-label">{title}</span>
				{/if}
			</Inline>
			{#if shown !== undefined && printed.length > 0}
				{@const source = shown.id}
				<Popover.Root bind:open={citationsOpen}>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Button {...props} variant="outline" class="shrink-0">
								<Icon name="lucide:quote" class="size-3.5" />
								<span>{t('app.reading.citations', { count: printed.length })}</span>
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="end" max_width={384}>
						<Stack gap="xs">
							<p class="text-label">{t('app.reading.printed')}</p>
							<Scroll name={t('app.reading.printed')} max="compact">
								<Stack gap="xs" divided>
									{#each printed as entry (entry.id)}
										<Button
											variant="ghost"
											class="h-auto w-full justify-between px-2 py-1.5 text-left"
											onclick={() => {
												at = { source, page: entry.page };
												pane = 0;
												citationsOpen = false;
											}}
										>
											<Stack gap="none" class="min-w-0">
												<span class="truncate text-xs font-medium text-foreground">
													{entry.value}
												</span>
												<span class="truncate text-meta">{entry.text}</span>
											</Stack>
											{#if entry.page !== null}
												<span class="shrink-0 text-meta tabular-nums">
													{t('app.reading.page')}
													{entry.page}
												</span>
											{/if}
										</Button>
									{/each}
								</Stack>
							</Scroll>
						</Stack>
					</Popover.Content>
				</Popover.Root>
			{/if}
		</Cluster>
		{@render children()}
	</Stack>
{/snippet}

{#if shown === undefined}
	{@render read()}
{:else}
	{@const body = shown.body}
	<Split
		ratio="half"
		collapse="switch"
		collapse_at="compact"
		gap="md"
		switch_labels={[t('app.reading.document'), title]}
		bind:active={pane}
		end={read}
	>
		{#snippet start()}
			<Bound height="min(36rem, calc(100dvh - 14rem))">
				<Cover size="fill" gap="sm" {...sources.length > 1 ? { top: pick } : {}}>
					{#if typeof body === 'string'}
						<Scroll name={t('app.reading.document')} size="fill">
							<p class="whitespace-pre-wrap text-sm">{body}</p>
						</Scroll>
					{:else if body.mime.startsWith('image/')}
						<Scroll name={t('app.reading.document')} size="fill">
							<Image
								src={ctx.file_url(body)}
								alt={body.name}
								class="w-full rounded-md border border-border bg-card"
								image_class="h-auto w-full object-contain"
							/>
						</Scroll>
					{:else}
						<PdfPreview
							url={`${ctx.file_url(body)}${page === null ? '' : `#page=${page}`}`}
							title={shown.name}
							filename={body.name}
							height="100%"
						/>
					{/if}
				</Cover>
			</Bound>
		{/snippet}
	</Split>
{/if}
