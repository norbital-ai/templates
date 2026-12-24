<script lang="ts">
	/** The families of a jurisdiction that research has not looked at: the latest run of each failed. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { CellOverflow } from '@norbital-ai/ui';
	import { observe } from '@norbital-ai/ui/effect';
	import {
		FAMILIES,
		SETTINGS_FAMILY
	} from '../../../data/model/statutory_finding/service/research.js';

	let { ctx, code }: { ctx: PageContext; code: string } = $props();
	const latest = ([SETTINGS_FAMILY, ...FAMILIES] as const).map((family) => ({
		family,
		runs: observe(() =>
			ctx.runs('statutory_research', { where: { input: { eq: { code, family } } }, limit: 1 })
		)
	}));
	const missed = $derived(
		latest.flatMap(({ family, runs }) =>
			runs.current?.rows[0]?.status === 'failed' ? [ctx.t(`law_family.${family}`)] : []
		)
	);
	const line = $derived(ctx.t('scheduled.research_missed', { families: missed.join(', ') }));
</script>

{#if missed.length > 0}<span class="min-w-0 text-sm text-tone-warning-text">
		<CellOverflow text={line}>{line}</CellOverflow>
	</span>{/if}
