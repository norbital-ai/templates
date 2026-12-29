import type { CreditAmountKey } from '../../service/credit_release/+service.js';

/**
 * Shared SQL Server (compatibility level 100+) credit exposure & overdue queries: Kingdee's own
 * `p_IC_InitCreditInstantData` & `v_IC_CreditPlan_AR` formula (partial DO hooking `FAllHookQty / FQty * FConsignAmount`,
 * `t_rp_ARBillOfSH` audited receipts/advances/refunds, `ICSaleEntry` + `FAdjustAmount` + `t_Rp_BegData` +
 * `t_RP_ARPBill`, and `v_IC_CreditPlan_AR` due dates).
 */

/**
 * Customer-card credit: Kingdee blocks a delivery by the limit on the customer's card, so that is the limit, whatever
 * `ICCreditObject` still holds of an earlier write.
 */
export const orgCreditManaged =
	"o.FDeleted=0 AND o.FIsCreditMgr<>0 AND LTRIM(RTRIM(ISNULL(o.FCreditLimit,'')))<>''";
export const orgCreditLimit = "REPLACE(LTRIM(RTRIM(o.FCreditLimit)),',','')";

const sqlLiteral = (sql: string) => `N'${sql.replaceAll("'", "''")}'`;

const EXPOSURE_TABLE_DECL = `DECLARE @exp TABLE (
 customer_id int PRIMARY KEY,
 invoices_audited numeric(28,4) NOT NULL,
 invoices_paid numeric(28,4) NOT NULL,
 refunds_unsettled numeric(28,4) NOT NULL,
 receipts_unsettled numeric(28,4) NOT NULL,
 advances_unsettled numeric(28,4) NOT NULL,
 stock_out_audited numeric(28,4) NOT NULL,
 stock_out_hooked numeric(28,4) NOT NULL
);`;

/**
 * Populates `@exp` for the distinct `FItemID` set produced by `customerSourceSql`.
 */
export function populateExposureSql(customerSourceSql: string): string {
	const query = `CREATE TABLE #cust (FItemID int PRIMARY KEY);
INSERT INTO #cust SELECT DISTINCT FItemID FROM (${customerSourceSql}) src WHERE FItemID IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM #cust) RETURN;
SELECT c.FItemID AS customer_id,
 CONVERT(numeric(28,4), COALESCE(inv.invoiced,0) + COALESCE(adj.invoiced,0) + COALESCE(beg.invoiced,0) + COALESCE(oth.invoiced,0) + COALESCE(oth_adj.invoiced,0)) AS invoices_audited,
 CONVERT(numeric(28,4), COALESCE(inv.paid,0) + COALESCE(oth.paid,0)) AS invoices_paid,
 CONVERT(numeric(28,4), COALESCE(rc.refunds,0) + COALESCE(rc_adj.refunds,0)) AS refunds_unsettled,
 CONVERT(numeric(28,4), COALESCE(rc.receipts,0) + COALESCE(rc_adj.receipts,0)) AS receipts_unsettled,
 CONVERT(numeric(28,4), COALESCE(rc.advances,0) + COALESCE(rc_adj.advances,0) + COALESCE(beg.advances,0)) AS advances_unsettled,
 CONVERT(numeric(28,4), COALESCE(d.issued,0)) AS stock_out_audited,
 CONVERT(numeric(28,4), COALESCE(d.hooked,0)) AS stock_out_hooked
FROM #cust c
LEFT JOIN (
 SELECT s.FCustID AS customer_id,
  COALESCE(SUM(CASE WHEN s.FTranType IN (80,602) THEN e.FStdAmountIncludeTax ELSE e.FStdAmount END),0) AS invoiced,
  COALESCE(SUM(CASE WHEN s.FSaleStyle=100 THEN 0 ELSE e.FCheckAmount END),0) AS paid
 FROM dbo.ICSale s
 JOIN #cust cc ON cc.FItemID=s.FCustID
 JOIN dbo.ICSaleEntry e ON e.FInterID=s.FInterID
 WHERE ISNULL(s.FCheckerID,0)>0 AND s.FTranType IN (80,86,602,601) AND s.FCancellation=0
 GROUP BY s.FCustID
) inv ON inv.customer_id=c.FItemID
LEFT JOIN (
 SELECT s.FCustID AS customer_id, COALESCE(SUM(s.FAdjustAmount),0) AS invoiced
 FROM dbo.ICSale s
 JOIN #cust cc ON cc.FItemID=s.FCustID
 WHERE ISNULL(s.FCheckerID,0)>0 AND s.FTranType IN (80,86,602,601) AND s.FCancellation=0 AND s.FAdjustAmount<>0
 GROUP BY s.FCustID
) adj ON adj.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FComID AS customer_id,
  COALESCE(SUM(CASE WHEN b.FClassTypeID IN (1000500,1000501,1000520) THEN e.FRemainAmount ELSE 0 END),0) AS invoiced,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000510 THEN e.FRemainAmount ELSE 0 END),0) AS advances
 FROM dbo.t_Rp_BegData b
 JOIN #cust cc ON cc.FItemID=b.FComID
 JOIN dbo.t_Rp_BegDataEntry e ON e.FInterID=b.FInterID
 WHERE b.FClassTypeID IN (1000500,1000501,1000520,1000510)
 GROUP BY b.FComID
) beg ON beg.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FCustomer AS customer_id, COALESCE(SUM(e.FAmount),0) AS invoiced, COALESCE(SUM(e.FCheckAmount),0) AS paid
 FROM dbo.t_RP_ARPBill b
 JOIN #cust cc ON cc.FItemID=b.FCustomer
 JOIN dbo.t_RP_ARPBillEntry e ON e.FBillID=b.FBillID
 WHERE ISNULL(b.FChecker,0)>0 AND b.FClassTypeID=1000021
 GROUP BY b.FCustomer
) oth ON oth.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FCustomer AS customer_id, COALESCE(SUM(b.FAdjustAmount),0) AS invoiced
 FROM dbo.t_RP_ARPBill b
 JOIN #cust cc ON cc.FItemID=b.FCustomer
 WHERE ISNULL(b.FChecker,0)>0 AND b.FClassTypeID=1000021 AND b.FAdjustAmount<>0
 GROUP BY b.FCustomer
) oth_adj ON oth_adj.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FCustomer AS customer_id,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000015 THEN e.FSettleAmount+e.FDiscount-(-e.FCheckAmount) ELSE 0 END),0) AS refunds,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000005 THEN e.FSettleAmount+e.FDiscount-e.FCheckAmount ELSE 0 END),0) AS receipts,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000014 THEN e.FSettleAmount+e.FDiscount-e.FCheckAmount ELSE 0 END),0) AS advances
 FROM dbo.t_RP_NewReceiveBill b
 JOIN #cust cc ON cc.FItemID=b.FCustomer
 JOIN dbo.t_rp_ARBillOfSH e ON e.FBillID=b.FBillID
 WHERE ISNULL(b.FChecker,0)>0 AND (b.FRP_CN=2 OR b.FConfirm=1)
  AND b.FClassTypeID IN (1000005,1000014,1000015)
 GROUP BY b.FCustomer
) rc ON rc.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FCustomer AS customer_id,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000015 THEN -b.FAdjustAmount ELSE 0 END),0) AS refunds,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000005 THEN b.FAdjustAmount ELSE 0 END),0) AS receipts,
  COALESCE(SUM(CASE WHEN b.FClassTypeID=1000014 THEN b.FAdjustAmount ELSE 0 END),0) AS advances
 FROM dbo.t_RP_NewReceiveBill b
 JOIN #cust cc ON cc.FItemID=b.FCustomer
 WHERE ISNULL(b.FChecker,0)>0 AND (b.FRP_CN=2 OR b.FConfirm=1)
  AND b.FClassTypeID IN (1000005,1000014,1000015) AND b.FAdjustAmount<>0
 GROUP BY b.FCustomer
) rc_adj ON rc_adj.customer_id=c.FItemID
LEFT JOIN (
 SELECT b.FSupplyID AS customer_id,
  COALESCE(SUM(e.FConsignAmount),0) AS issued,
  COALESCE(SUM(CASE WHEN e.FQty=0 THEN 0 ELSE CONVERT(numeric(18,2), ISNULL(e.FAllHookQty,0) / e.FQty * e.FConsignAmount) END),0) AS hooked
 FROM dbo.ICStockBill b
 JOIN #cust cc ON cc.FItemID=b.FSupplyID
 JOIN dbo.ICStockBillEntry e ON e.FInterID=b.FInterID
 WHERE b.FTranType=21 AND b.FStatus>0 AND b.FCancellation=0
 GROUP BY b.FSupplyID
) d ON d.customer_id=c.FItemID`;

	return `${EXPOSURE_TABLE_DECL}
DECLARE @expSql nvarchar(max) = ${sqlLiteral(query)};
INSERT INTO @exp EXEC sys.sp_executesql @expSql;`;
}

const OVERDUE_SUMMARY_TABLE_DECL = `DECLARE @ovSummary TABLE (
 customer_id int PRIMARY KEY,
 oldest_days int NULL,
 invalid_terms int NOT NULL
);`;

/** Populates `@ovSummary` (oldest open AR day count + invalid term count) from `v_IC_CreditPlan_AR`. */
export function populateOverdueSummarySql(customerSourceSql: string): string {
	return `${OVERDUE_SUMMARY_TABLE_DECL}
INSERT INTO @ovSummary SELECT c.FItemID AS customer_id,
 MAX(CASE WHEN p.FRemainAmount>0 THEN DATEDIFF(day,p.FDate,GETDATE()) END) AS oldest_days,
 COALESCE(SUM(CASE WHEN p.FRemainAmount>0 AND (p.FDate IS NULL OR p.FDate<='19010101') THEN 1 ELSE 0 END),0) AS invalid_terms
FROM (${customerSourceSql}) c
LEFT JOIN dbo.v_IC_CreditPlan_AR p ON p.FCustID=c.FItemID AND p.FChecked=1
GROUP BY c.FItemID;`;
}

/** The amounts of a customer that Kingdee's credit formula adds and takes, each a column of `@exp`. */
export const creditAmounts = [
	'invoices_audited',
	'invoices_paid',
	'refunds_unsettled',
	'receipts_unsettled',
	'advances_unsettled',
	'stock_out_audited',
	'stock_out_hooked'
] as const satisfies readonly CreditAmountKey[];

/** A delivery order `b` that still waits for its audit. */
export const deliveryWaits = 'b.FTranType=21 AND b.FStatus=0 AND b.FCancellation=0 AND b.FROB<>-1';
/**
 * What is on a delivery order `b`, as one hash: its customer and its lines (goods, quantity, amount), in any order. A DO
 * saved again as it was keeps it. The read and the write both take it from here, so an approval compares like with like.
 */
export const deliveryContents = `CONVERT(varchar(64),HASHBYTES('SHA2_256',CONVERT(nvarchar(20),b.FSupplyID)+N'|'+ISNULL((
  SELECT CONVERT(nvarchar(20),e.FItemID)+N' '+CONVERT(nvarchar(40),CONVERT(decimal(28,10),ISNULL(e.FQty,0)))+N' '+CONVERT(nvarchar(40),CONVERT(decimal(28,10),ISNULL(e.FConsignAmount,0)))+N';'
  FROM dbo.ICStockBillEntry e WHERE e.FInterID=b.FInterID
  ORDER BY e.FItemID,CONVERT(decimal(28,10),ISNULL(e.FQty,0)),CONVERT(decimal(28,10),ISNULL(e.FConsignAmount,0)) FOR XML PATH('')),N'')),2)`;
/** What a delivery order `b` adds to what its customer owes. */
export const deliveryTotal =
	'(SELECT CONVERT(decimal(28,2),ISNULL(SUM(e.FConsignAmount),0)) FROM dbo.ICStockBillEntry e WHERE e.FInterID=b.FInterID)';

/** Reads KIS `t_SystemProfile` `IC/CreditEnable` into `@credit_enabled`. */
export const READ_CREDIT_ENABLED_SQL = `DECLARE @credit_enabled varchar(20) = (SELECT TOP (1) LTRIM(RTRIM(ISNULL(CONVERT(varchar(20),FValue),''))) FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey='CreditEnable');`;
