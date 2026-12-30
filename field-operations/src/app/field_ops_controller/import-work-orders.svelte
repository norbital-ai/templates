<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Form } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';

	const RunHandle = Schema.Struct({ id: Schema.String });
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

	let { ctx }: { ctx: PageContext<'field_ops_controller'> } = $props();
	const t = ctx.t;
	let submittedRunId = $state<string | null>(null);
	const recent = $derived(
		submittedRunId === null
			? null
			: ctx.runs.list({ automation: 'job_assignments_import_work_orders', limit: 5 })
	);
	const leftOut = $derived.by(() => {
		if (submittedRunId === null) return [];
		const run = recent?.current?.rows.find((row) => row.id === submittedRunId);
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
		on_outcome={(outcome) => {
			if (outcome.kind === 'committed') {
				const handle = Option.getOrUndefined(Schema.decodeUnknownOption(RunHandle)(outcome.output));
				submittedRunId = handle?.id ?? null;
			} else if (outcome.kind === 'running') {
				submittedRunId = outcome.run;
			}
		}}
	/>
	{#if leftOut.length > 0}
		<Alert.Root variant="warning">
			<Alert.Title>
				{leftOut.length === 1
					? t('app.field_ops_controller.import_left_out_one')
					: t('app.field_ops_controller.import_left_out_many', { count: leftOut.length })}
			</Alert.Title>
			<Alert.Description>
				<Stack as="ul" gap="xs" class="list-inside list-disc">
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
				</Stack>
			</Alert.Description>
		</Alert.Root>
	{/if}
</Stack>
