import { kingdeeWriteTarget } from './configuration.js';
import { Predicate, Schema } from 'effect';

const Connection = Schema.Struct({
	state: Schema.String,
	databaseVerified: Schema.optionalKey(Schema.Boolean)
});
const AttentionHealth = Schema.Struct({
	health: Schema.Struct({
		state: Schema.Literal('attention'),
		message: Schema.optionalKey(Schema.NullOr(Schema.String))
	})
});
const ErrorStatus = Schema.Struct({
	error: Schema.optionalKey(Schema.NullOr(Schema.String))
});
const DirectApproval = Schema.Struct({ directApproveOrders: Schema.Literal(true) });
export const directApprovalEnabled = (configuration: unknown) =>
	Schema.is(DirectApproval)(configuration);
const DirectCreditConfig = Schema.Struct({
	baseCurrency: Schema.optionalKey(Schema.NullOr(Schema.String)),
	writeAccount: Schema.optionalKey(Schema.NullOr(Schema.String)),
	directWriteCreditLimit: Schema.optionalKey(Schema.NullOr(Schema.Boolean))
});

export function kingdeeConnectionStatus(instance: { active: boolean; status: unknown }) {
	if (!instance.active || !Schema.is(Connection)(instance.status)) return 'off';
	switch (instance.status.state) {
		case 'connected':
			return instance.status.databaseVerified === true ? 'connected' : 'off';
		case 'error':
			return 'connection_error';
		default:
			return 'off';
	}
}
const Failing = Schema.Struct({ failing: Schema.Record(Schema.String, Schema.String) });

export type KingdeeInstance = {
	readonly id?: string;
	readonly name?: string;
	readonly active: boolean;
	readonly status: unknown;
	readonly configuration?: unknown;
};

type WorkspaceKingdeeHealth =
	| { readonly status: 'healthy' }
	| { readonly status: 'attention'; readonly detail: string | null }
	| { readonly status: 'failing'; readonly detail: string | null };

type WorkspaceKingdeeSummary =
	| { readonly state: 'not_configured' }
	| { readonly state: 'off' }
	| { readonly state: 'connection_error'; readonly detail: string | null }
	| {
			readonly state: 'connected';
			readonly health: WorkspaceKingdeeHealth;
			readonly directCreditWrite: boolean;
	  };

export const kingdeeIntegrationRead = {
	sys_integration: {
		where: { integration: { eq: 'kingdee' } },
		// Strict read. An oversized result must fail instead of reporting partial health.
		fields: ['name', 'active', 'status', 'configuration']
	}
} as const;

export function kingdeeStatusDetail(instance: Pick<KingdeeInstance, 'status'>): string | null {
	if (Schema.is(ErrorStatus)(instance.status) && instance.status.error?.trim())
		return instance.status.error.trim();
	if (Schema.is(AttentionHealth)(instance.status) && instance.status.health.message?.trim())
		return instance.status.health.message.trim();
	return null;
}

function ledgerDetail(instance: KingdeeInstance) {
	const detail = kingdeeStatusDetail(instance);
	return instance.name ? (detail ? `${instance.name} · ${detail}` : instance.name) : detail;
}

function kingdeeHasFailing(instance: Pick<KingdeeInstance, 'active' | 'status'>): boolean {
	if (!instance.active) return false;
	return (
		Schema.is(Failing)(instance.status) &&
		Predicate.isObject(instance.status.failing) &&
		Object.keys(instance.status.failing).length > 0
	);
}

export function kingdeeDirectCreditWrite(
	instance: Pick<KingdeeInstance, 'configuration'>
): boolean {
	if (!Schema.is(DirectCreditConfig)(instance.configuration)) return false;
	return (
		instance.configuration.directWriteCreditLimit === true &&
		instance.configuration.baseCurrency === 'CNY' &&
		kingdeeWriteTarget(instance.configuration) !== null
	);
}

export function workspaceKingdeeSummary(
	instances: readonly KingdeeInstance[]
): WorkspaceKingdeeSummary {
	if (instances.length === 0) return { state: 'not_configured' };
	const errored = instances.find((one) => kingdeeConnectionStatus(one) === 'connection_error');
	const connected = instances.filter((one) => kingdeeConnectionStatus(one) === 'connected');
	if (connected.length > 0) {
		const failingOne = errored ?? connected.find(kingdeeHasFailing);
		const attentionOne = failingOne
			? null
			: instances.find(
					(one) =>
						one.active &&
						(kingdeeConnectionStatus(one) === 'off' || Schema.is(AttentionHealth)(one.status))
				);
		const health: WorkspaceKingdeeHealth = failingOne
			? { status: 'failing', detail: ledgerDetail(failingOne) }
			: attentionOne
				? { status: 'attention', detail: ledgerDetail(attentionOne) }
				: { status: 'healthy' };
		return {
			state: 'connected',
			health,
			directCreditWrite: connected.some((one) => kingdeeDirectCreditWrite(one))
		};
	}
	if (errored)
		return {
			state: 'connection_error',
			detail: ledgerDetail(errored)
		};
	return { state: 'off' };
}

/** The Kingdee feeds whose figures a page judges for freshness. */
export const feeds = {
	stock: 'stock_snapshots.sync.kingdee',
	commitments: 'source_stock_commitments.sync.kingdee',
	lotCosts: 'source_lot_costs.sync.kingdee',
	credit: 'credit_snapshots.sync.kingdee'
} as const;
const Observed = Schema.Struct({ observed: Schema.Record(Schema.String, Schema.String) });
export type Ledger = { readonly active: boolean; readonly status: unknown };

/** Only a completed read confirms a feed. A connection, a clock tick or a failure cannot confirm it. */
export function confirmedAt(
	ledger: Ledger,
	feed: (typeof feeds)[keyof typeof feeds]
): string | null {
	if (kingdeeConnectionStatus(ledger) !== 'connected' || !Schema.is(Observed)(ledger.status))
		return null;
	const at = ledger.status.observed[feed];
	return at && Number.isFinite(Date.parse(at)) ? at : null;
}
