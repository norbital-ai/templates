<script lang="ts">
	// Unified status badge for a credit release case.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type Row } from '@norbital-ai/ui';

	let { ctx, row }: { ctx: PageContext; row: Row } = $props();

	const SOURCE_STATUSES = ['blocked', 'released', 'cleared', 'withdrawn', 'bypassed'] as const;
	type SourceStatus = (typeof SOURCE_STATUSES)[number];
	type DisplayStatus = SourceStatus | 'approved' | 'awaiting';

	const state = $derived.by((): DisplayStatus => {
		const raw = row['source_status'];
		const source: SourceStatus = SOURCE_STATUSES.find((value) => value === raw) ?? 'blocked';
		if (source !== 'blocked' || row['approval_status'] !== 'approved') return source;
		return row['$approval'] ? 'awaiting' : 'approved';
	});
	const variant = $derived(
		state === 'blocked' || state === 'bypassed'
			? ('destructive' as const)
			: state === 'awaiting'
				? ('warning' as const)
				: state === 'approved' || state === 'released'
					? ('success' as const)
					: ('outline' as const)
	);
</script>

<Badge {variant}>{ctx.t(`models.credit_releases.fields.status.${state}`)}</Badge>
