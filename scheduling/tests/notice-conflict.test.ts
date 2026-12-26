import { describe, expect, it, layer, vi } from '@effect/vitest';
import { Instant } from '@norbital-ai/fuselage';
import { type Provider } from '@norbital-ai/fuselage/engine';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Predicate, Schema } from 'effect';
import {
	DELIVERY,
	deliverNoticeRows,
	moves,
	stripRegressingDelivery
} from '../src/lib/notice-delivery.js';
import { fixtureId, present } from './test-runtime.js';

const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
/** The WhatsApp message a send queued. */
const MESSAGE = fixtureId('sys_message', '019ad736-f330-7000-a470-f87a20a7b8aa');

const noticeFixture: Parameters<typeof deliverNoticeRows>[0][number] = {
	id: fixtureId('customer_notices', '0d500007-0000-4000-8000-000000000001'),
	revision: 1,
	subject: 'Booked',
	body: 'Confirmed',
	customer: { phone: '+15550100101' }
};

describe('notice delivery rules', () => {
	it.effect('reloads fresh revisions on ActConflict without sending WhatsApp twice', () =>
		Effect.gen(function* () {
			const send = vi.fn(() => Effect.succeed(MESSAGE));
			const reload = vi.fn(() => Effect.succeed([{ id: noticeFixture.id, revision: 2 }]));
			const write = vi
				.fn<
					(
						set: Parameters<Parameters<typeof deliverNoticeRows>[2]>[0]
					) => ReturnType<Parameters<typeof deliverNoticeRows>[2]>
				>()
				.mockReturnValueOnce(
					Effect.fail(
						new ActConflict({
							records: [{ model: 'customer_notices', id: noticeFixture.id }]
						})
					)
				)
				.mockReturnValueOnce(Effect.void);

			yield* deliverNoticeRows([noticeFixture], send, write, reload);
			expect(send).toHaveBeenCalledTimes(1);
			expect(reload).toHaveBeenCalledTimes(1);
			expect(write).toHaveBeenCalledTimes(2);
			expect(write.mock.calls[0]?.[0]).toEqual([
				{
					target: { id: noticeFixture.id, revision: 1 },
					set: { whatsapp_message: MESSAGE, whatsapp_error: null }
				}
			]);
			expect(write.mock.calls[1]?.[0]).toEqual([
				{
					target: { id: noticeFixture.id, revision: 2 },
					set: { whatsapp_message: MESSAGE, whatsapp_error: null }
				}
			]);
		})
	);

	it.effect('records why a notice was not sent, beside the ones that were', () =>
		Effect.gen(function* () {
			const other = {
				...noticeFixture,
				id: fixtureId('customer_notices', '0d500007-0000-4000-8000-000000000002')
			};
			const write = vi.fn(
				(_set: Parameters<Parameters<typeof deliverNoticeRows>[2]>[0]) => Effect.void
			);
			yield* deliverNoticeRows(
				[noticeFixture, other],
				(notice) =>
					notice.id === other.id
						? Effect.fail(new Error('Number not on WhatsApp'))
						: Effect.succeed(MESSAGE),
				write,
				() => Effect.succeed([])
			);
			expect(write.mock.calls[0]?.[0]).toEqual([
				{
					target: { id: noticeFixture.id, revision: 1 },
					set: { whatsapp_message: MESSAGE, whatsapp_error: null }
				},
				{
					target: { id: other.id, revision: 1 },
					set: { whatsapp_message: null, whatsapp_error: 'Number not on WhatsApp' }
				}
			]);
		})
	);

	it.effect('does not retry a refused status write', () =>
		Effect.gen(function* () {
			const send = vi.fn(() => Effect.succeed(MESSAGE));
			const reload = vi.fn(() => Effect.succeed([]));
			const write = vi.fn(() =>
				Effect.fail(new ActRefused({ code: 'forbidden', message: 'Cannot record delivery' }))
			);
			expect(
				yield* Effect.flip(deliverNoticeRows([noticeFixture], send, write, reload))
			).toMatchObject({ _tag: 'ActRefused' });
			expect(send).toHaveBeenCalledTimes(1);
			expect(write).toHaveBeenCalledTimes(1);
			expect(reload).toHaveBeenCalledTimes(0);
		})
	);

	it('advances email delivery states monotonically and keeps bounces/failures final', () => {
		expect(moves(null, 'queued')).toBe(true);
		expect(moves('queued', 'sent')).toBe(true);
		expect(moves('delivered', 'sent')).toBe(false);
		expect(moves('opened', 'delivered')).toBe(false);
		expect(moves('bounced', 'delivered')).toBe(false);
		expect(moves('bounced', 'replied')).toBe(true);
		expect(moves('failed', 'opened')).toBe(false);
	});

	it.prop(
		'moves forms a monotonic order where bounced/failed advance only to replied, and stripRegressingDelivery preserves timestamps',
		{
			current: Schema.NullOr(Schema.Literals([...DELIVERY])),
			next: Schema.Literals([...DELIVERY])
		},
		({ current, next }) => {
			if (current === null || next === 'replied') {
				expect(moves(current, next)).toBe(true);
			} else if (current === 'bounced' || current === 'failed') {
				expect(moves(current, next)).toBe(false);
			}
			const set = {
				delivery: next,
				delivery_reason: 'detail',
				sent_at: '2026-09-29T08:01:00.000Z',
				opened_at: '2026-09-29T08:15:00.000Z'
			};
			const filtered = stripRegressingDelivery(current, set);
			expect(filtered.sent_at).toBe(set.sent_at);
			expect(filtered.opened_at).toBe(set.opened_at);
			if (moves(current, next)) {
				expect('delivery' in filtered && filtered.delivery).toBe(next);
			} else {
				expect('delivery' in filtered).toBe(false);
				expect('delivery_reason' in filtered).toBe(false);
			}
		},
		{ arbitrary: { seed: 20261003, runs: 100 } }
	);
});

const NoticeRow = Schema.Struct({
	id: Schema.String,
	revision: Schema.Int,
	to_address: Schema.NullOr(Schema.String),
	whatsapp_message: Schema.NullOr(Schema.String),
	whatsapp_error: Schema.NullOr(Schema.String),
	delivery: Schema.NullOr(Schema.String),
	sent_at: Schema.NullOr(Schema.String),
	delivered_at: Schema.NullOr(Schema.String),
	opened_at: Schema.NullOr(Schema.String),
	replied_at: Schema.NullOr(Schema.String),
	reply_excerpt: Schema.NullOr(Schema.String)
});

const NoticesPage = Schema.Struct({ rows: Schema.Array(NoticeRow) });

const emailProvider: Provider = {
	driver: 'email',
	id: 'fake',
	label: 'Fake Email',
	setup: { kind: 'form', steps: [], fields: [{ name: 'key', label: 'Key', secret: true }] },
	async open(ctx) {
		return {
			async pair(input) {
				const key = Predicate.isObject(input) ? input['key'] : undefined;
				if (typeof key !== 'string') throw new Error('a key is required');
				await ctx.credentials.write(new Map([['credential', { key }]]));
				await ctx.status({ state: 'connected', account: key });
			},
			async close() {}
		};
	}
};

layer(
	TestWorkspace.layer({
		root: `${process.cwd()}/`,
		now: '2026-09-29T08:00:00.000Z',
		providers: [emailProvider]
	}),
	{ excludeTestServices: true }
)('customer notice mail sync and concurrent revision recovery', (it) => {
	it.effect(
		'delivers notices over mail sync, folds monotonic lifecycle events, and recovers revision conflicts',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const mailRes = yield* admin.create.sys_integration([
					{ integration: 'email', name: 'Workspace Mail', owner: null }
				]);
				if (mailRes.kind !== 'committed') throw new Error(JSON.stringify(mailRes));
				const mailInstance = present(mailRes.records.find((r) => r.model === 'sys_integration')).id;
				yield* t.integrations.pair(mailInstance, { key: 'desk@example.test' });

				const created = yield* admin.create.customer_notices([
					{
						customer: CUSTOMER,
						subject: 'Appointment confirmed',
						body: 'Your appointment is confirmed for tomorrow.'
					}
				]);
				if (created.kind !== 'committed') throw new Error(JSON.stringify(created));
				const noticeId = fixtureId(
					'customer_notices',
					present(created.records.find((r) => r.model === 'customer_notices')).id
				);

				const readNotice = Effect.fnUntraced(function* () {
					const page = yield* Schema.decodeUnknownEffect(NoticesPage)(
						yield* admin.query.customer_notices({
							name: 'row',
							where: { id: { eq: noticeId } },
							limit: 1
						})
					);
					return present(page.rows[0]);
				});

				const initial = yield* readNotice();
				expect(initial.to_address).toBe('customer-one@example.test');
				expect(initial.delivery).toBe('queued');

				// Outbound mail sync drains outbox -> queues outbound sys_message -> run_due delivers it
				yield* t.syncs.deliver();
				yield* t.run_due();
				const [sentMsg] = yield* t.db.rows(
					Schema.Struct({ id: Schema.String, provider_id: Schema.NullOr(Schema.String) }),
					{
						text: `SELECT id, provider_id FROM sys_message WHERE integration = $1 AND direction = 'outbound' ORDER BY seq DESC LIMIT 1`,
						params: [mailInstance]
					}
				);
				const providerId = present(present(sentMsg).provider_id);

				yield* t.event(mailInstance, {
					kind: 'delivery',
					provider_id: providerId,
					report: { kind: 'delivered', at: '2026-09-29T08:05:00.000Z', provider: 'fake' }
				});
				yield* t.syncs.read('customer_notices.sync.mail', { instance: mailInstance });

				const synced = yield* readNotice();
				expect(synced.delivery).toBe('delivered');
				expect(synced.delivered_at).toBe('2026-09-29T08:05:00.000Z');
				expect(synced.sent_at).toBe('2026-09-29T08:00:00.000Z');

				const regress = yield* admin.update.customer_notices([
					{
						target: { id: noticeId, revision: synced.revision },
						set: {
							delivery: 'sent',
							delivery_reason: 'stale',
							sent_at: Instant.make('2026-09-29T08:01:00.000Z')
						}
					}
				]);
				if (regress.kind !== 'committed') throw new Error(JSON.stringify(regress));

				const afterDelivered = yield* readNotice();
				expect(afterDelivered.delivery).toBe('delivered');
				expect(afterDelivered.delivered_at).toBe('2026-09-29T08:05:00.000Z');
				expect(afterDelivered.sent_at).toBe('2026-09-29T08:01:00.000Z');
				expect(afterDelivered.revision).toBeGreaterThan(initial.revision);
				// no WhatsApp account is connected: the notice says so in words
				expect(afterDelivered.whatsapp_message).toBeNull();
				expect(afterDelivered.whatsapp_error).toBe(
					'No active workspace WhatsApp account is connected.'
				);

				// Real ActConflict recovery: pass the stale `initial.revision` into deliverNoticeRows;
				// reload fetches `afterDelivered.revision` and commits the message id cleanly. The mail's own
				// message stands in for the WhatsApp one: the ref must name a stored message.
				const waMessage = fixtureId('sys_message', present(sentMsg).id);
				const sendWa = vi.fn(() => Effect.succeed(waMessage));
				yield* deliverNoticeRows(
					[
						{
							id: noticeId,
							revision: initial.revision,
							subject: 'Appointment confirmed',
							body: 'Your appointment is confirmed for tomorrow.',
							customer: { phone: '+15550100101' }
						}
					],
					sendWa,
					(set) => admin.update.customer_notices(set),
					(refreshIds) =>
						Effect.gen(function* () {
							const page = yield* Schema.decodeUnknownEffect(NoticesPage)(
								yield* admin.query.customer_notices({
									name: 'row',
									where: { id: { in: refreshIds } },
									limit: refreshIds.length + 1
								})
							);
							return page.rows.map((r) => ({
								id: fixtureId('customer_notices', r.id),
								revision: r.revision
							}));
						})
				);
				expect(sendWa).toHaveBeenCalledTimes(1);
				const afterRecovery = yield* readNotice();
				expect(afterRecovery.whatsapp_message).toBe(waMessage);
				expect(afterRecovery.whatsapp_error).toBeNull();
				expect(afterRecovery.delivery).toBe('delivered');

				// Opened report advances delivery forward to `opened`
				yield* t.event(mailInstance, {
					kind: 'delivery',
					provider_id: providerId,
					report: { kind: 'opened', at: '2026-09-29T08:15:00.000Z', provider: 'fake' }
				});
				yield* t.syncs.read('customer_notices.sync.mail', { instance: mailInstance });
				const afterOpened = yield* readNotice();
				expect(afterOpened.delivery).toBe('opened');
				expect(afterOpened.opened_at).toBe('2026-09-29T08:15:00.000Z');
			})
	);
});
