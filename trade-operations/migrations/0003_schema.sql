-- 0003_schema.sql: 28 step(s), from f96e033dbee336ab4c3c9851533cec5a2be832acec39922cc7d3c7c3a1ebf22a to abc801e7cfca7d1abd5aa631ce98bda8377d915650eb9546ff2e36e76e2dd4d4.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:constraint:source_payables.source_payables__ck__80bbe7a2 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__80bbe7a2";

-- step drop:constraint:source_receivables.source_receivables__ck__6b6a31bf (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__6b6a31bf";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__2d4d5f68 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__2d4d5f68";

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"}},"fields":{"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"notes":{"kind":"text","optional":true},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"packaging":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"status":{"initial":"draft","kind":"state","states":{"confirmed":{},"draft":{"to":["confirmed"]}}},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"title":{"kind":"text"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true},"delivery_place":{"kind":"text","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"valid_from":{"kind":"date","optional":true},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","status","ordered_on"]},{"on":["party"]},{"on":["owner"]}],"record_label":"record.number","search":{"text":["number","title","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"fields":{"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund"]},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["order","reference"],"name":"one_source_receipt_per_order"}]}'::jsonb);

-- step replace:history:schema:source_sales_lines (additive)
select fus_history_register('source_sales_lines','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"booked_cost":{"kind":"decimal","optional":true,"scale":10},"booked_cost_currency":{"kind":"currency","optional":true},"business_on":{"kind":"date"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"freight":{"currency":"currency","kind":"money","optional":true},"kind":{"kind":"enum","values":["shipment","return","invoice_only","invoice"]},"lot_number":{"kind":"text","optional":true},"net_amount":{"currency":"currency","kind":"money","optional":true},"order":{"inverse":"source_sales_lines","kind":"ref","optional":true,"to":"orders"},"order_line":{"hidden":true,"kind":"text","optional":true},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_dimensions":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"customer_region":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}},"source_updated_at":{"kind":"instant"},"tax_amount":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8}},"indexes":[{"on":["active","kind","business_on"]},{"on":["order"]},{"on":["lot_number"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"credit_check":{"kind":"enum","optional":true,"values":["passed","failed","released","bypassed","unchecked"]},"credit_check_detail":{"kind":"text","optional":true},"credit_checked_at":{"kind":"instant","optional":true},"currency":{"kind":"currency"},"documents":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"sha256":{"kind":"text"},"url":{"kind":"text"}},"kind":"object","many":true}},"due_on":{"kind":"date","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant","optional":true},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:credit_snapshots (additive)
select fus_history_register('credit_snapshots','{"audit":true,"computed":{"credit_available":{"expr":{"minus":[{"field":"credit_limit"},{"field":"credit_used"}]},"kind":"decimal","scale":2}},"fields":{"as_of":{"kind":"instant"},"credit_hold":{"default":false,"kind":"bool"},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"party":{"kind":"ref","to":"parties"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["party"]}],"record_label":"record.party.name","search":{"text":["party","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:stock_snapshots (additive)
select fus_history_register('stock_snapshots','{"audit":true,"fields":{"as_of":{"kind":"instant"},"currency":{"kind":"currency","optional":true},"external_code":{"kind":"text"},"lot_number":{"kind":"text","optional":true},"on_hand":{"kind":"decimal","scale":3},"product":{"kind":"ref","to":"products"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"warehouse":{"kind":"ref","to":"warehouses"}},"indexes":[{"on":["product","warehouse"]}],"record_label":"record.product.name + '' · '' + record.warehouse.name + (record.lot_number != null ? '' · '' + record.lot_number : '''')","search":{"text":["product","warehouse","lot_number","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_payables (additive)
select fus_history_register('source_payables','{"audit":true,"fields":{"accruals":{"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"text"},"period":{"kind":"text"}},"kind":"object","many":true}},"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"shard":{"default":0,"kind":"int"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step replace:history:schema:source_purchase_lines (additive)
select fus_history_register('source_purchase_lines','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"billed_amount":{"currency":"currency","kind":"money","optional":true},"business_on":{"kind":"date"},"currency":{"kind":"currency"},"due_on":{"kind":"date","optional":true},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["receipt","invoice"]},"lot_number":{"kind":"text","optional":true},"net_amount":{"currency":"currency","kind":"money","optional":true},"open_amount":{"currency":"currency","kind":"money","optional":true},"order_reference":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"product_code":{"kind":"text"},"product_name":{"kind":"text","optional":true},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"supplier_code":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_amount":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"},"upstream":{"kind":"text","optional":true},"warehouse_code":{"kind":"text","optional":true}},"indexes":[{"on":["lot_number","active","kind"]},{"on":["source","product_code","lot_number"]}],"record_label":"record.reference","search":{"text":["reference","supplier_name","product_name","lot_number","order_reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_receivables (additive)
select fus_history_register('source_receivables','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}},"observed_at":{"kind":"instant"},"shard":{"default":0,"kind":"int"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step data:source_sales_lines.source_dimensions (data)
-- hazard: the shape of source_sales_lines.source_dimensions changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_sales_lines); the check below counts the rows the new shape still refuses.
-- step check:source_sales_lines.source_dimensions (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_sales_lines" where "source_dimensions" is not null and store_json_valid("source_dimensions", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"customer_region":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_sales_lines.source_dimensions refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_payables.entries (data)
-- hazard: the shape of source_payables.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_payables); the check below counts the rows the new shape still refuses.
-- step check:source_payables.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_payables" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_payables.entries refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_receivables.entries (data)
-- hazard: the shape of source_receivables.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_receivables); the check below counts the rows the new shape still refuses.
-- step check:source_receivables.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_receivables" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_receivables.entries refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:source_sales_lines.source_sales_lines__ck__70355ee8 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_sales_lines" where (("source_dimensions" is null or store_json_valid("source_dimensions", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"customer_region":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_sales_lines__ck__70355ee8 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_sales_lines" add constraint "source_sales_lines__ck__70355ee8" check (("source_dimensions" is null or store_json_valid("source_dimensions", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"customer":{"kind":"text","optional":true},"customer_id":{"kind":"text","optional":true},"customer_region":{"kind":"text","optional":true},"employee":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"product":{"kind":"text","optional":true},"product_category":{"kind":"text","optional":true},"product_code":{"kind":"text","optional":true}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:source_payables.source_payables__ck__d1933f1e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__d1933f1e refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__d1933f1e" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_receivables.source_receivables__ck__7801b14e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__7801b14e refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__7801b14e" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}}'::jsonb) is true));

-- step create:index:orders.orders__ix__6a0fb92f (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__6a0fb92f" on "orders" ("direction", "status", "ordered_on");

-- step create:index:source_payments.source_payments__ix__e47c665e (additive)
-- operational risk: writes-blocked, table-scan
create index "source_payments__ix__e47c665e" on "source_payments" ("order", "active");

-- step create:index:source_payments.source_payments__ix__fa2c8615 (additive)
-- operational risk: writes-blocked, table-scan
create index "source_payments__ix__fa2c8615" on "source_payments" ("invoice", "active");

-- step create:index:source_payments.source_payments__ix__e467c14d (additive)
-- operational risk: writes-blocked, table-scan
create index "source_payments__ix__e467c14d" on "source_payments" ("active", "settled_on");

-- step create:index:source_sales_lines.source_sales_lines__ix__b96cde56 (additive)
-- operational risk: writes-blocked, table-scan
create index "source_sales_lines__ix__b96cde56" on "source_sales_lines" ("active", "kind", "business_on");

-- step create:index:source_sales_lines.source_sales_lines__ix__03931c54 (additive)
-- operational risk: writes-blocked, table-scan
create index "source_sales_lines__ix__03931c54" on "source_sales_lines" ("lot_number");

-- step create:index:transactions.transactions__ix__5f6ee1ac (additive)
-- operational risk: writes-blocked, table-scan
create index "transactions__ix__5f6ee1ac" on "transactions" ("order", "kind", "status");

-- step create:index:transactions.transactions__ix__dc86c79a (additive)
-- operational risk: writes-blocked, table-scan
create index "transactions__ix__dc86c79a" on "transactions" ("kind", "status", "issued_on");

-- step create:index:transactions.transactions__ix__d9c4928e (additive)
-- operational risk: writes-blocked, table-scan
create index "transactions__ix__d9c4928e" on "transactions" ("source", "reference");

-- step create:index:stock_snapshots.stock_snapshots__ix__768118c5 (additive)
-- operational risk: writes-blocked, table-scan
create index "stock_snapshots__ix__768118c5" on "stock_snapshots" ("product", "warehouse");

-- step create:index:source_purchase_lines.source_purchase_lines__ix__d2608477 (additive)
-- operational risk: writes-blocked, table-scan
create index "source_purchase_lines__ix__d2608477" on "source_purchase_lines" ("lot_number", "active", "kind");

-- step create:index:source_purchase_lines.source_purchase_lines__ix__fbb5542f (additive)
-- operational risk: writes-blocked, table-scan
create index "source_purchase_lines__ix__fbb5542f" on "source_purchase_lines" ("source", "product_code", "lot_number");
