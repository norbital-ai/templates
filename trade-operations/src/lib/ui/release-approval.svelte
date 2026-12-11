<script lang="ts">
	// Where a credit release stands with its approvers. The write that asks for one is kept as `approved` while they
	// decide, so a release still in their hands says so instead.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type Row } from '@norbital-ai/ui';

	let { ctx, row }: { ctx: PageContext; row: Row } = $props();
</script>

{#if row['$approval']}
	<Badge variant="warning">{ctx.t('component.credit_release_awaiting')}</Badge>
{:else if row['approval_status'] === 'approved'}
	<Badge variant="success">
		{ctx.t('models.credit_releases.fields.approval_status.approved')}
	</Badge>
{:else}
	<Badge variant="outline">{ctx.t('models.credit_releases.fields.approval_status.none')}</Badge>
{/if}
