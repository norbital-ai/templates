<!--
@component
How far a document's reading is: its files opened, its values read, its checks made.
-->
<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Timeline, progressOf, progressText } from '@norbital-ai/ui';
	import { observe } from '@norbital-ai/ui/effect';
	import { Stack } from '@norbital-ai/ui/layout';

	let {
		ctx,
		document,
		on_again
	}: { ctx: PageContext; document: Id<'documents'>; on_again: (() => void) | null } = $props();
	const t = ctx.t;

	const runs = observe(() =>
		ctx.runs('read_document', { where: { input: { eq: { document } } }, limit: 1 })
	);
	const run = $derived(runs.current?.rows[0] ?? null);
	const stopped = $derived(run !== null && (run.status === 'failed' || run.status === 'stopped'));
	const ratio = $derived(run?.status === 'running' ? (progressOf(run) ?? 0) : 0);
	const at = $derived(ratio >= 0.9 ? 2 : ratio >= 0.35 ? 1 : 0);
	const stages = $derived([t('read.files'), t('read.values'), t('read.checks')]);
	const entries = $derived(
		stages.map((title, index) => ({
			key: title,
			title,
			...(index < at
				? { icon: 'lucide:check', tone: 'success' as const }
				: index === at
					? {
							icon: stopped ? 'lucide:circle-alert' : 'lucide:loader-circle',
							status: 'active' as const,
							line: [
								stopped
									? t('read.stopped')
									: run?.status === 'running'
										? (progressText(run) ?? '')
										: t('read.waiting')
							].filter((part) => part !== '')
						}
					: { icon: 'lucide:circle', status: 'future' as const })
		}))
	);
</script>

<Stack gap="md" class="p-2">
	<Timeline {entries} label={t('read.progress')} />
	{#if stopped && on_again !== null}
		<div><Button onclick={on_again}>{t('read.again')}</Button></div>
	{/if}
</Stack>
