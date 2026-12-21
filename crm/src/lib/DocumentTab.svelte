<script lang="ts">
	/** A company's (or, with `project`, a job's) documents from the template catalogue, one at a time. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id } from '@norbital-ai/fuselage';
	import { EmptyState, SegmentedControl } from '@norbital-ai/ui';
	import { Scroll, Stack } from '@norbital-ai/ui/layout';
	import DocumentView from './DocumentView.svelte';
	import { LATEST_VERSIONS, latestWhere } from './documents.js';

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
	const catalogue = $derived.by(() => {
		if (latestVersions === null) return null;
		// fuselage-check:allow page-read-waterfall -- no read answers each key's latest row, so the titles wait for the versions
		return ctx.query({
			// fuselage-check:allow page-read-limit -- the where names one row per key
			template_documents: { where: latestVersions, fields: ['title', 'key', 'version'] }
		});
	});
	const templates = $derived(catalogue?.current?.template_documents.rows ?? []);
	let chosen = $state<string | null>(null);
	const key = $derived(chosen ?? templates[0]?.key ?? null);
</script>

<Scroll name="documents" size="fill" inset>
	{#if key === null}
		<EmptyState variant="inset" title={t('documents.none')} />
	{:else}
		<Stack gap="md">
			<SegmentedControl
				label={t('customer.documents')}
				options={templates.map((template) => ({ value: template.key, label: template.title }))}
				value={key}
				on_change={(next) => (chosen = next)}
				class="self-start"
			/>
			{#key key}
				<DocumentView {ctx} {company} templateKey={key} {...project ? { project } : {}} />
			{/key}
		</Stack>
	{/if}
</Scroll>
