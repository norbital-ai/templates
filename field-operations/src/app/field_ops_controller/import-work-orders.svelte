<script lang="ts">
	/** Imports a work-order sheet, and names the rows the latest import left out. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { observe } from '@norbital-ai/ui/effect';
	import { Alert, Form } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';

	const LeftOut = Schema.Struct({
		unlocated: Schema.Array(
			Schema.Struct({
				row: Schema.Number,
				title: Schema.String,
				site: Schema.String,
				scheduled_for: Schema.String
			})
		)
	});

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	const latest = observe(() => ctx.runs('job_assignments_import_work_orders', { limit: 1 }));
	const leftOut = $derived.by(() => {
		const run = latest.current?.rows[0];
		if (run?.status !== 'succeeded' || !('result' in run)) return [];
		return Option.match(Schema.decodeUnknownOption(LeftOut)(run.result), {
			onNone: () => [],
			onSome: ({ unlocated }) => unlocated
		});
	});
</script>

<Stack gap="md">
	<Form
		{ctx}
		of={{ automation: 'job_assignments_import_work_orders' }}
		fields={['file']}
		size="content"
	/>
	{#if leftOut.length > 0}
		<Alert.Root variant="warning">
			<Alert.Title>
				{t('app.field_ops_controller.import_left_out', { count: leftOut.length })}
			</Alert.Title>
			<Alert.Description>
				<ul class="list-disc pl-4">
					{#each leftOut as { row, title, site, scheduled_for } (row)}
						<li>
							{t('app.field_ops_controller.import_left_out_row', {
								row,
								title,
								site,
								date: scheduled_for
							})}
						</li>
					{/each}
				</ul>
			</Alert.Description>
		</Alert.Root>
	{/if}
</Stack>
