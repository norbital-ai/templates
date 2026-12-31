import { kingdeePurchaseAccount } from './configuration.js';

export type Direction = 'sales' | 'purchasing';
/**
 * The KIS tables one direction lives in: an SO (81) ships through deliveries (`ICStockBill` 21), billed by sales
 * invoices (`ICSale`) and settled by receipts against AR (`t_RP_Contact` FRP=1); a PO (71) arrives through receipts
 * (`ICStockBill` 1), billed by purchase invoices (`ICPurchase`) and settled by payments against AP (FRP=0).
 */
export const bills = {
	sales: {
		direction: 'sales',
		name: 'sales',
		label: 'SO',
		order: 'SEOrder',
		// the column that says which order of ours this is
		correlation: 'FUUID',
		type: 81,
		party: 'FCustID',
		parties: 't_Organization',
		price: { exclusive: 'FAuxPrice', inclusive: 'FTaxPrice', rate: 'FCESS', tax: 'FTaxAmt' },
		// the account set's custom columns: a line's 包装规格备注 and 采购订单号 (the PO that supplies it), and the other
		// side's own number for the order (客户订单号), which reads `unnamed` where it has none
		notes: {
			packaging: 'FEntrySelfS0172',
			purchaseOrder: 'FEntrySelfS0173',
			partyOrder: { column: 'FHeadSelfS0192', unnamed: '-' }
		},
		movement: 21,
		invoice: 'ICSale',
		// the VAT invoice (专用发票, 80/602) and the ordinary one (普通发票, 86/601), whose lines carry no amount with tax: theirs is the total
		invoiceTypes: ['80', '86', '601', '602'],
		ordinaryInvoiceTypes: ['86', '601'],
		invoiceGross: 'line.FAllAmount',
		settlement: { rp: 1, type: 3, source: 5 },
		ids: { delivery: 'delivery', invoice: 'invoice', settlement: 'receipt' }
	},
	purchasing: {
		direction: 'purchasing',
		name: 'purchase',
		label: 'PO',
		order: 'POOrder',
		correlation: 'FTplOrderID',
		type: 71,
		party: 'FSupplyID',
		parties: 't_Supplier',
		// FTaxRate is a PO line's discount; its VAT rate is FCess
		price: { exclusive: 'FPrice', inclusive: 'FAuxTaxPrice', rate: 'FCess', tax: 'FTaxAmount' },
		// the supplier's own number for the order is 供应商订单编号
		notes: {
			packaging: 'FEntrySelfP0263',
			purchaseOrder: null,
			partyOrder: { column: 'FHeadSelfP0255', unnamed: '' }
		},
		movement: 1,
		invoice: 'ICPurchase',
		invoiceTypes: ['75', '76'],
		ordinaryInvoiceTypes: ['76'],
		// KIS leaves a purchase invoice's FAllAmount at 0
		invoiceGross: 'line.FAmount+line.FTaxAmount',
		settlement: { rp: 0, type: 4, source: 6 },
		ids: { delivery: 'receipt', invoice: 'purchase_invoice', settlement: 'payment' }
	}
} as const;
export type Bill = (typeof bills)[Direction];
/**
 * Whether a delivery (or receipt) of the order `head` is saved and not audited, on a line still open. Kingdee closes an
 * order the moment all of it is on saved deliveries, but its goods only move when they are audited: until then the order
 * still wants them.
 */
export const awaitsAudit = (bill: Bill, head: string) =>
	`EXISTS(SELECT 1 FROM dbo.${bill.order}Entry waiting JOIN dbo.ICStockBillEntry moved ON moved.FOrderInterID=waiting.FInterID AND moved.FOrderEntryID=waiting.FEntryID JOIN dbo.ICStockBill doc ON doc.FInterID=moved.FInterID WHERE waiting.FBrNO=${head}.FBrNo AND waiting.FInterID=${head}.FInterID AND waiting.FMrpClosed=0 AND doc.FTranType=${bill.movement} AND doc.FStatus=0 AND doc.FCancellation=0 AND doc.FROB<>-1)`;
/** Why such an order takes no change. */
export const unauditedDelivery =
	'All of this order is on a delivery that Kingdee has not audited. Audit or delete that delivery first.';
/** The directions a ledger syncs: its POs too once its purchase documents are verified. */
export const directionsOf = (configuration: unknown): readonly Direction[] =>
	kingdeePurchaseAccount(configuration) === null ? ['sales'] : ['sales', 'purchasing'];
