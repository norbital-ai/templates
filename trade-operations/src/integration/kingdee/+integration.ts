import { integration } from '@norbital-ai/fuselage';
import { testSourceStates, SourceUnavailable } from './polling.js';
import {
	kingdeeConfiguration,
	orderSetup,
	kingdeeCreditAccount,
	kingdeeCreditPolicyOf,
	kingdeeInvoiceAnalysisAccount,
	kingdeeOrgCreditPolicy,
	kingdeePayablesAccount,
	kingdeePurchaseAccount,
	kingdeePurchaseListingAccount,
	kingdeeReceivablesAccount,
	kingdeeStockAvailabilityAccount,
	kingdeeStockLotCostAccount,
	kingdeeWriteAccount
} from './configuration.js';
import { checkKingdee } from './check.js';
import { testCreditLimitWrite } from './credit-limit-write.js';
import { testCreditReleaseSource } from './credit-release-source.js';
import { observeCredit } from './credit-source.js';
import { testPurchaseListing } from './purchase-listing.js';
import { testAccounts } from './accounts.js';
import { directionsOf } from './bills.js';
import { testDocuments } from './documents.js';
import { testPayments } from './payments.js';
import { bindings } from './source-bindings.js';
import { testStockDays } from './stock-days.js';
import { testTradeLines } from './trade-lines.js';
import { testStockCommitments } from './stock-commitments.js';
import { testStockLotCosts } from './stock-lot-costs.js';
import { sourcePage, WRONG_ACCOUNT } from './sql.js';
import { testDirectApproveOrder } from './submission.js';

export default integration('kingdee', {
	description: 'integrations.kingdee.description',
	driver: 'sqlserver',
	credential: {
		connectionString: { kind: 'text' }
	},
	configuration: kingdeeConfiguration,
	every: '5min',
	check: function* (ctx) {
		return yield* checkKingdee(ctx);
	},
	test: function* (ctx) {
		// A ledger may be read-only or configured solely for direct credit changes.
		const writesOrders = Boolean(ctx.configuration.currencyBindings?.trim());
		if (writesOrders) {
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
			yield* observeCredit(ctx, account, policy);
			yield* testCreditReleaseSource(
				ctx,
				account,
				policy === kingdeeOrgCreditPolicy ? 'card' : 'table'
			);
		}
		const directions = directionsOf(ctx.configuration);
		yield* testDocuments(ctx, directions);
		yield* testPayments(ctx, directions);
		const state = yield* testSourceStates(ctx, Object.values(bindings));
		if (
			ctx.configuration.writeAccount?.trim() &&
			kingdeeWriteAccount(ctx.configuration)?.toLowerCase() !== state.account
		)
			return yield* new SourceUnavailable({ reason: WRONG_ACCOUNT });
		for (const source of Object.values(bindings)) {
			// SQL Server checks columns and SELECT permissions even when the projection returns no rows.
			yield* sourcePage(ctx, source, { limit: 0 });
		}
		if (writesOrders) {
			const account = kingdeeWriteAccount(ctx.configuration);
			if (
				kingdeePurchaseAccount(ctx.configuration) !== null &&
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
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Delivery and invoice lines require a verified account identity'
				});
			yield* testTradeLines(ctx, account);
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
			yield* testAccounts(ctx, 'sales', account);
		}
		if (ctx.configuration.payablesAccount?.trim()) {
			const account = kingdeePayablesAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Payables aging requires a verified account identity'
				});
			yield* testAccounts(ctx, 'purchasing', account);
		}
		if (ctx.configuration.stockAvailabilityAccount?.trim()) {
			const account = kingdeeStockAvailabilityAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Stock availability requires a verified account identity'
				});
			yield* testStockCommitments(ctx, account);
			yield* testStockDays(ctx, account);
		}
		if (ctx.configuration.stockLotCostAccount?.trim()) {
			const account = kingdeeStockLotCostAccount(ctx.configuration);
			if (account === null)
				return yield* new SourceUnavailable({
					reason: 'Purchase lot costs require a verified account identity'
				});
			yield* testStockLotCosts(ctx, account);
		}
	}
});
