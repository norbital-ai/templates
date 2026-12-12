import { integration } from '@norbital-ai/fuselage';
import { sourceState, SourceUnavailable } from './polling.js';
import {
	kingdeeConfiguration,
	orderSetup,
	kingdeeDeliveryCostAccount,
	kingdeeInvoiceAnalysisAccount,
	kingdeePayablesAccount,
	kingdeePurchaseAccount,
	kingdeePurchaseListingAccount,
	kingdeeReceivablesAccount,
	kingdeeStockAvailabilityAccount,
	kingdeeStockLotCostAccount,
	kingdeeWriteAccount
} from './configuration.js';
import {
	kingdeeCreditAccount,
	kingdeeCreditPolicy,
	kingdeeCreditPolicyOf
} from './configuration.js';
import { testCreditLimitWrite } from './credit-limit-write.js';
import { testCreditReleaseSource } from './credit-release-source.js';
import { testCreditSource } from './credit-source.js';
import { invoiceAnalysisProjection } from './invoice-analysis.js';
import { testPayables } from './payables.js';
import { testPurchaseListing } from './purchase-listing.js';
import { testPurchases } from './purchases.js';
import { testReceivables } from './receivables.js';
import { bindings } from './source-bindings.js';
import { testStockCommitments } from './stock-commitments.js';
import { testStockLotCosts } from './stock-lot-costs.js';
import { testDeliveryCosts } from './order-source.js';
import { sourcePage, WRONG_ACCOUNT } from './sql.js';
import { testDirectApproveOrder } from './submission.js';

export default integration('kingdee', {
	description: 'integrations.kingdee.description',
	driver: 'sqlserver',
	credential: {
		connectionString: { kind: 'text' }
	},
	configuration: kingdeeConfiguration,
	test: function* (ctx) {
		// A ledger may be read-only or configured solely for direct credit changes.
		const autoApproval =
			ctx.configuration.directApproveOrders === true ||
			ctx.configuration.directApprovePurchaseOrders === true;
		if (ctx.configuration.currencyBindings?.trim() || autoApproval) {
			const setup = orderSetup(ctx.configuration);
			if (setup.kind === 'incomplete')
				return yield* new SourceUnavailable({
					reason: `Check ${setup.field} before enabling Kingdee order submission.`
				});
		}
		if (ctx.configuration.creditPolicy || ctx.configuration.creditAccount?.trim()) {
			const account = kingdeeCreditAccount(ctx.configuration);
			const policy = kingdeeCreditPolicyOf(ctx.configuration.creditPolicy);
			if (policy === null || account === null || ctx.configuration.baseCurrency !== 'CNY')
				return yield* new SourceUnavailable({
					reason:
						'Credit requires a supported KIS credit policy, CNY and a verified account identity'
				});
			yield* testCreditSource(ctx, account, policy);
			if (policy === kingdeeCreditPolicy) yield* testCreditReleaseSource(ctx, account);
		}
		for (const source of Object.values(bindings)) {
			const state = yield* sourceState(ctx, source);
			if (
				ctx.configuration.writeAccount?.trim() &&
				kingdeeWriteAccount(ctx.configuration)?.toLowerCase() !== state.account
			)
				return yield* new SourceUnavailable({ reason: WRONG_ACCOUNT });
			// SQL Server checks columns and SELECT permissions even when the projection returns no rows.
			yield* sourcePage(ctx, source, { limit: 0 });
		}
		if (autoApproval) {
			const account = kingdeeWriteAccount(ctx.configuration);
			if (
				ctx.configuration.directApprovePurchaseOrders &&
				kingdeePurchaseAccount(ctx.configuration) !== account
			)
				return yield* new SourceUnavailable({
					reason: 'Direct purchase approval requires the same verified purchase and write accounts'
				});
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Direct order approval requires a verified writeAccount pin'
				});
			yield* testDirectApproveOrder(ctx, account);
		}
		if (ctx.configuration.directWriteCreditLimit === true) {
			const account = kingdeeWriteAccount(ctx.configuration);
			if (account === null || ctx.configuration.baseCurrency !== 'CNY')
				return yield* new SourceUnavailable({
					reason:
						'Direct credit limit writes require CNY baseCurrency and a verified writeAccount pin'
				});
			yield* testCreditLimitWrite(ctx, account, ctx.configuration.creditPolicy);
		}
		if (ctx.configuration.invoiceAnalysisAccount?.trim()) {
			const account = kingdeeInvoiceAnalysisAccount(ctx.configuration);
			const state = yield* sourceState(ctx, invoiceAnalysisProjection);
			if (account === null || state.account !== account)
				return yield* new SourceUnavailable({ reason: WRONG_ACCOUNT });
			yield* sourcePage(ctx, invoiceAnalysisProjection, { limit: 0, account });
		}
		if (ctx.configuration.purchaseAccount?.trim()) {
			const account = kingdeePurchaseAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Purchase documents require a verified account identity'
				});
			yield* testPurchases(ctx, account);
		}
		if (ctx.configuration.purchaseListingAccount?.trim()) {
			const account = kingdeePurchaseListingAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Purchase listing requires a verified account identity'
				});
			yield* testPurchaseListing(ctx, account);
		}
		if (ctx.configuration.receivablesAccount?.trim()) {
			const account = kingdeeReceivablesAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Receivables aging requires a verified account identity'
				});
			yield* testReceivables(ctx, account);
		}
		if (ctx.configuration.payablesAccount?.trim()) {
			const account = kingdeePayablesAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Payables aging requires a verified account identity'
				});
			yield* testPayables(ctx, account, ctx.configuration.baseCurrency);
		}
		if (ctx.configuration.stockAvailabilityAccount?.trim()) {
			const account = kingdeeStockAvailabilityAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Stock availability requires a verified account identity'
				});
			yield* testStockCommitments(ctx, account);
		}
		if (ctx.configuration.stockLotCostAccount?.trim()) {
			const account = kingdeeStockLotCostAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Purchase lot costs require a verified account identity'
				});
			yield* testStockLotCosts(ctx, account);
		}
		if (ctx.configuration.deliveryCostAccount?.trim()) {
			const account = kingdeeDeliveryCostAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Booked delivery cost requires a verified account identity'
				});
			yield* testDeliveryCosts(ctx, account);
		}
	}
});
