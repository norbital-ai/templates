import { Effect, Exit } from 'effect';
import { expect, it } from '@effect/vitest';
import { confirm, draft, workspace } from './kit.js';
import { direct } from './synced-kit.js';
import { firstRow } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

it.effect(
	'files documents on an active order under the order read scope and refuses archived orders',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const { order } = yield* draft(t, 'purchasing');
			const purchaser = yield* t.as(t.member(['procurement']));
			const admin = yield* t.as(t.admin);
			const readOrder = () => admin.query.orders({ name: 'row', where: { id: { eq: order } } });
			const uploaded = yield* purchaser.upload('order_files.file', {
				name: 'signed-return.png',
				mime: 'image/png',
				bytes: new Uint8Array(
					Buffer.from(
						'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGP8//8/AwMDEwMYAAAkBgMBXaJOiAAAAABJRU5ErkJggg==',
						'base64'
					)
				)
			});
			if (uploaded.kind !== 'committed') throw new Error('Expected uploaded file');
			const file = uploaded.output;
			const title = 'Signed return';
			const fileOn = () => purchaser.create.order_files([{ order, file, title }]);
			const before = firstRow((yield* readOrder()).rows);
			const filed = committed(yield* fileOn()).of('order_files').id;
			expect(firstRow((yield* readOrder()).rows)).toEqual(before);
			yield* confirm(t, order);
			expect(
				(yield* (yield* t.as(t.member(['sales']))).query.order_files({ name: 'default' })).rows
			).toEqual([]);
			expect(
				(yield* (yield* t.as(t.member(['finance']))).query.order_files({ name: 'default' })).rows
			).toMatchObject([{ id: filed, file: { id: file.id }, title }]);
			for (const verb of ['update', 'delete'] as const)
				expect(
					yield* direct(t, admin.authority, {
						model: 'order_files',
						verb,
						input:
							verb === 'update'
								? [{ target: filed, set: { title: 'Replace' } }]
								: [{ target: filed }]
					})
				).not.toMatchObject({ kind: 'committed' });
			committed(
				yield* admin.update.orders([
					{ target: yield* t.target('orders', order), set: { archived: true } }
				])
			).of('orders');
			expect(Exit.isFailure(yield* Effect.exit(fileOn()))).toBe(true);
		})
);
