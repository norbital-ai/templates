/**
 * Invoice lines a clerk entered by hand, which name no source document. Month end bills a delivery provisionally, the
 * next month reverses that bill, and the VAT invoice that replaces it is keyed in: `FSourceTranType` is 0 and the line
 * note is its only lineage. The note is the SO number, with `-NN` the SO's NNth delivery where it has several. It
 * counts only for an SO of the invoice's own customer.
 */
const notedOrders = `SELECT line.FInterID AS fid,line.FEntryID AS entry,line.FItemID AS item,ABS(line.FQty) AS quantity,head.FDate AS billed_on,
 so.fid AS order_fid,so.reference AS order_number,so.nth
FROM dbo.ICSaleEntry line
JOIN dbo.ICSale head ON head.FInterID=line.FInterID
CROSS APPLY (SELECT LTRIM(RTRIM(line.FNote)) AS note) written
CROSS APPLY (SELECT CASE WHEN written.note LIKE '%-[0-9][0-9]' OR written.note LIKE '%-[0-9][0-9][A-Z]'
 THEN LEN(written.note)-CHARINDEX('-',REVERSE(written.note)) END AS stem) cut
CROSS APPLY (SELECT TOP 1 named.FInterID AS fid,named.FBillNo AS reference,
 CASE WHEN named.FBillNo<>written.note THEN CONVERT(int,SUBSTRING(written.note,cut.stem+2,2)) END AS nth
 FROM dbo.SEOrder named WHERE named.FChangeMark=0 AND named.FCustID=head.FCustID
 AND named.FBillNo IN (written.note,LEFT(written.note,cut.stem))
 ORDER BY CASE WHEN named.FBillNo=written.note THEN 0 ELSE 1 END,named.FInterID) so
WHERE ISNULL(line.FSourceTranType,0)=0 AND written.note<>''`;
/**
 * The source line each noted line bills, as a linked line states it: the SO's one delivery line of that product and
 * quantity made by then (the NNth delivery's, where the note counts them), else the SO's only line of the product.
 * Price-only adjustments or multi-batch lines whose note unambiguously names the customer's SO still keep `order_fid`
 * with `source_entry = NULL` so order-level credit/debit notes are never dropped.
 */
export const notedLines = `SELECT noted.fid,noted.entry,noted.order_fid,noted.order_number,moved.delivered_on,
 CASE WHEN moved.fid IS NOT NULL THEN 21 WHEN sold.entry IS NOT NULL THEN 81 END AS source_type,
 COALESCE(moved.fid,CASE WHEN sold.entry IS NOT NULL THEN noted.order_fid END) AS source_fid,
 COALESCE(moved.entry,sold.entry) AS source_entry
FROM (${notedOrders}) noted
OUTER APPLY (SELECT TOP 1 alike.fid,alike.entry,alike.delivered_on FROM (
 SELECT shipped.*,COUNT(*) OVER () AS found,COUNT(*) OVER (PARTITION BY shipped.nth) AS found_in_nth FROM (
  SELECT doc.FInterID AS fid,doc.FDate AS delivered_on,goods.FEntryID AS entry,goods.FItemID AS item,goods.FQty AS quantity,
   DENSE_RANK() OVER (ORDER BY doc.FDate,doc.FInterID) AS nth
  FROM dbo.ICStockBillEntry goods JOIN dbo.ICStockBill doc ON doc.FInterID=goods.FInterID
  WHERE goods.FSourceTranType=81 AND goods.FSourceInterId=noted.order_fid
   AND doc.FTranType=21 AND doc.FROB=1 AND doc.FCancellation=0) shipped
 WHERE shipped.item=noted.item AND shipped.quantity=noted.quantity AND shipped.delivered_on<=noted.billed_on) alike
 WHERE alike.found=1 OR (alike.nth=noted.nth AND alike.found_in_nth=1)) moved
OUTER APPLY (SELECT MIN(line.FEntryID) AS entry FROM dbo.SEOrderEntry line
 WHERE line.FInterID=noted.order_fid AND line.FItemID=noted.item HAVING COUNT(*)=1) sold`;
