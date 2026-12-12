// A posted invoice follows its ERP schedule. A settled plan retains the last scheduled
// date. Sentinel dates must not turn undated items into collectible debt.
export const validDate = (expr: string) =>
	`CASE WHEN ${expr}>=CONVERT(datetime,'19000101',112) AND ${expr}<CONVERT(datetime,'30000101',112) THEN ${expr} END`;
export const paymentPlans = (rp: 0 | 1) => `(
 SELECT FInterID,
  MIN(CASE WHEN FRemainAmount<>0 OR FRemainAmountFor<>0 THEN ${validDate('FDate')} END) AS open_due,
  MAX(${validDate('FDate')}) AS last_due
 FROM dbo.${rp === 1 ? 't_RP_Plan_Ar' : 't_RP_Plan_Ap'} WHERE FRP=${rp} GROUP BY FInterID
)`;
