<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { Id, ListRow } from '@norbital-ai/fuselage';
	import { Table, Tabs, open_record } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { onRow, onSelection, type RowAct } from '../../lib/row-actions.js';

	/** The follow-up portal request a booking answers, read by the booking composer. */
	const BOOKING_REQUEST = Symbol.for('scheduling.booking_request');

	let { ctx }: { ctx: PageContext } = $props();
	const t = (...args: Parameters<PageContext['t']>) => ctx.t(...args);
	const canUpdateBookings = $derived(ctx.catalog?.bookings?.update !== undefined);
	const canCreateBooking = $derived(ctx.catalog?.bookings?.create !== undefined);
	const canUpdateRequests = $derived(ctx.catalog?.booking_requests?.update !== undefined);

	const bookingActs = $derived<readonly RowAct<'bookings'>[]>(
		canUpdateBookings
			? [
					{
						icon: 'lucide:x-circle',
						name: t('app.schedule.cancel_booking'),
						description: t('app.schedule.cancel_booking_description'),
						confirm: t('app.schedule.cancel_booking_confirm'),
						run: (targets) => ctx.run('bookings_cancel', { targets })
					}
				]
			: []
	);

	const dismiss = (ids: readonly Id<'booking_requests'>[]) =>
		Effect.gen(function* () {
			const { booking_requests } = yield* ctx.query({
				booking_requests: { where: { id: { in: ids } }, fields: ['revision'], limit: ids.length }
			});
			return yield* ctx.act({
				'booking_requests.update': booking_requests.rows.map((target) => ({
					target,
					set: { status: 'closed' as const }
				}))
			});
		});

	/** Opens the booking composer on the request's customer, service and address; booking there settles it. */
	const bookAnotherTime = (id: Id<'booking_requests'>) =>
		Effect.gen(function* () {
			const request = (yield* ctx.query({
				booking_requests: {
					where: { id: { eq: id } },
					fields: ['phone', 'service', 'address', 'repeat', 'notes', 'availability'],
					limit: 1
				}
			})).booking_requests.rows[0];
			if (request === undefined) return;
			const { customers, availability_requests } = yield* ctx.query({
				customers: {
					where: { phone: { eq: request.phone } },
					fields: ['address', 'location'],
					limit: 1
				},
				availability_requests: {
					where: { id: { in: request.availability === null ? [] : [request.availability] } },
					fields: ['location'],
					limit: 1
				}
			});
			const customer = customers.rows[0];
			open_record('bookings', 'new', {
				values: {
					...(customer === undefined ? {} : { customer: customer.id }),
					service: request.service,
					address: request.address,
					location:
						availability_requests.rows[0]?.location ??
						(customer?.address === request.address ? customer.location : null),
					repeat: request.repeat,
					notes: request.notes
				},
				contexts: new Map([[BOOKING_REQUEST, request.id]])
			});
		});

	const requestActs = $derived<readonly RowAct<'booking_requests'>[]>(
		canUpdateRequests
			? [
					{
						icon: 'lucide:calendar-check',
						name: t('app.schedule.convert_request'),
						description: t('app.schedule.convert_request_description'),
						run: (targets) => ctx.run('booking_requests_convert', { targets })
					},
					{
						icon: 'lucide:x-circle',
						name: t('app.schedule.dismiss_request'),
						description: t('app.schedule.dismiss_request_description'),
						confirm: t('app.schedule.dismiss_request_confirm'),
						run: dismiss
					}
				]
			: []
	);
	const requestRowActions = $derived([
		...onRow(requestActs),
		...(canUpdateRequests && canCreateBooking
			? [
					{
						label: t('app.schedule.book_alternate_time'),
						run: (row: ListRow<'booking_requests'>) => bookAnotherTime(row.id)
					}
				]
			: [])
	]);

	const waiting = ctx.query({
		booking_requests: { where: { status: { eq: 'follow_up' } }, aggregate: { count: true } }
	});
	const waitingCount = $derived(waiting.current?.booking_requests.count ?? 0);
</script>

{#snippet all()}
	<Table
		{ctx}
		of="bookings"
		landmark="bookings"
		order_by={{ number: 'desc' }}
		toolbar={{ title: t('app.schedule.all_bookings'), actions: onSelection(bookingActs) }}
		columns={[
			'number',
			'customer',
			'service',
			'preference',
			'repeat',
			'status',
			'appointment_count'
		]}
		actions={onRow(bookingActs)}
	/>
{/snippet}

{#snippet requests()}
	<Table
		{ctx}
		of="booking_requests"
		order_by={{ number: 'desc' }}
		initial_filter={{ status: { eq: 'follow_up' } }}
		toolbar={{
			title: t('app.schedule.portal_requests'),
			new: false,
			actions: onSelection(requestActs)
		}}
		columns={['number', 'name', 'phone', 'service', 'start', 'status', 'outcome', 'booking']}
		actions={requestRowActions}
	/>
{/snippet}

<AppShell
	icon="lucide:calendar-plus"
	title={t('app.schedule.bookings_title')}
	description={t('app.schedule.bookings_description')}
	variant="full"
>
	<Tabs
		tabs={[
			{ name: 'all', title: t('app.schedule.all_bookings'), icon: 'lucide:list', body: all },
			{
				name: 'requests',
				title: t('app.schedule.portal_requests'),
				icon: 'lucide:inbox',
				body: requests,
				...(waitingCount === 0 ? {} : { count: waitingCount })
			}
		]}
	/>
</AppShell>
