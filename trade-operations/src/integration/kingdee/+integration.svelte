<script lang="ts" module>
	export const configuration_tab = 'section.data_freshness';
</script>

<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Stack } from '@norbital-ai/ui/layout';
	import CommercialSettingsForm from '../../lib/ui/commercial-settings-form.svelte';
	import KingdeeStatusBanner from '../../lib/ui/kingdee-status-banner.svelte';
	let { ctx }: { ctx: PageContext } = $props();
</script>

<Stack gap="md">
	<KingdeeStatusBanner {ctx} />
	<CommercialSettingsForm {ctx} fields={['stock_fresh_minutes']} />
</Stack>
