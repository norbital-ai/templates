-- 0011_schema.sql: 43 step(s), from fa479b1db58070c48e83784cc0f7bc0218f4d29963603b798a74cdb7330d58ff to 235356949789284849638fb832e066f23108b7e2a6720a3342ed69f190fc51bf.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:cost_estimates.cost_estimates__gin__4d8b35a6 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "cost_estimates__gin__4d8b35a6";

-- step replace:trigger:commercial_documents.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "commercial_documents";

-- step replace:trigger:commercial_documents.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "commercial_documents";

-- step replace:trigger:cost_estimates.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "cost_estimates";

-- step replace:trigger:cost_estimates.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "cost_estimates";

-- step drop:constraint:bim_settings.bim_settings__ck__35537d37 (additive)
-- operational risk: access-exclusive-lock
alter table "bim_settings" drop constraint if exists "bim_settings__ck__35537d37";

-- step drop:constraint:cost_estimates.cost_estimates__ck__0277fa78 (additive)
-- operational risk: access-exclusive-lock
alter table "cost_estimates" drop constraint if exists "cost_estimates__ck__0277fa78";

-- step drop:constraint:projects.projects__ck__656a1266 (additive)
-- operational risk: access-exclusive-lock
alter table "projects" drop constraint if exists "projects__ck__656a1266";

-- step drop:constraint:projects.projects__ck__e7af9a36 (additive)
-- operational risk: access-exclusive-lock
alter table "projects" drop constraint if exists "projects__ck__e7af9a36";

-- step drop:notNull:projects.bim_costing_dirty (additive)
-- operational risk: access-exclusive-lock
alter table "projects" alter column "bim_costing_dirty" drop not null;

-- step drop:default:projects.bim_costing_dirty (additive)
-- operational risk: access-exclusive-lock
alter table "projects" alter column "bim_costing_dirty" drop default;

-- step replace:default:bim_settings.material_densities (additive)
-- operational risk: access-exclusive-lock
alter table "bim_settings" alter column "material_densities" drop default;

-- step create:column:projects.bim_status (additive)
-- operational risk: access-exclusive-lock
alter table "projects" add column "bim_status" text default 'idle'::text;

-- step create:column:projects.bim_revision (additive)
-- operational risk: access-exclusive-lock
alter table "projects" add column "bim_revision" text;

-- step create:column:projects.bim_error (additive)
-- operational risk: access-exclusive-lock
alter table "projects" add column "bim_error" text;

-- step create:column:cost_estimates.bim_revision (additive)
-- operational risk: access-exclusive-lock
alter table "cost_estimates" add column "bim_revision" text;

-- step data:projects.bim_summary (data)
update "projects"
set
	"bim_error" = case when ("bim_file" is not null or "bim_takeoff" is not null) and "bim_costing_error" is not null then "bim_costing_error" else null end,
	"bim_revision" = coalesce("bim_takeoff"->>'id', "bim_file"->>'id'),
	"bim_status" = case
		when "bim_file" is null and "bim_takeoff" is null then 'idle'
		when "bim_costing_error" is not null then 'failed'
		when "bim_takeoff" is not null and "bim_costing_dirty" then 'analyzing'
		when "bim_summary"->>'stage' = 'costed' then 'ready'
		when "bim_summary"->>'stage' = 'prepared' then 'awaiting_review'
		when "bim_summary" is not null then 'ready'
		else 'pending_takeoff'
	end,
	"bim_summary" = case when "bim_summary" is not null then "bim_summary" - 'stage' else null end;
update "cost_estimates" ce
set "bim_revision" = p."bim_revision"
from "projects" p
where ce."project_id" = p."id" and ce."status" <> 'void' and p."bim_status" = 'ready';

-- step drop:column:cost_estimates.asset_signatures (destructive)
-- accept: drop:column:cost_estimates.asset_signatures
-- operational risk: access-exclusive-lock
alter table "cost_estimates" drop column if exists "asset_signatures" cascade;

-- step drop:column:projects.bim_costing_dirty (destructive)
-- accept: drop:column:projects.bim_costing_dirty
-- operational risk: access-exclusive-lock
alter table "projects" drop column if exists "bim_costing_dirty" cascade;

-- step drop:column:projects.bim_costing_error (destructive)
-- accept: drop:column:projects.bim_costing_error
-- operational risk: access-exclusive-lock
alter table "projects" drop column if exists "bim_costing_error" cascade;

-- step replace:history:schema:bim_settings (additive)
select fus_history_register('bim_settings','{"audit":true,"check":{"non_negative_tolerances":{"connection_gap_tol_m":{"gte":0},"duplicate_center_tol_m":{"gte":0},"shape_tolerance_pct":{"gte":0},"size_band_step_mm":{"gte":0}},"valid_confidence":{"min_confidence":{"gte":0.1,"lte":0.99}},"valid_variance":{"variance_flag_pct":{"gte":1,"lte":100}}},"fields":{"auto_deduplicate":{"default":true,"kind":"bool"},"auto_reclassify_generic":{"default":true,"kind":"bool"},"auto_split_multi_storey":{"default":true,"kind":"bool"},"code":{"default":"default","kind":"text"},"connection_gap_tol_m":{"default":0.05,"kind":"decimal","scale":3},"duplicate_center_tol_m":{"default":0.05,"kind":"decimal","scale":3},"exclude_ifc_classes":{"default":["IFCSPACE","IFCOPENINGELEMENT"],"kind":"text","many":true},"extra_property_keys":{"kind":"text","many":true,"optional":true},"material_densities":{"default":{"aluminium":2700,"copper":8960,"galvanised steel":7850,"stainless steel":7930,"steel":7850},"kind":"json","optional":true},"max_candidates":{"default":80,"kind":"int","max":250,"min":10},"max_proposals":{"default":30,"kind":"int","max":200,"min":0},"max_visual_archetypes":{"default":200,"kind":"int","max":2000,"min":1},"min_confidence":{"default":0.7,"kind":"decimal","scale":2},"name":{"default":"Default BIM Takeoff & Cleanup Policy","kind":"text"},"notes":{"format":"markdown","kind":"text","optional":true},"service_aliases":{"default":{"chilled_water":["chilled water","chw","chws","chwr","condenser water","cws","cwr","chiller","cooling tower"],"domestic_cold_water":["domestic cold","cold water","potable","dcw","cw supply","water supply"],"domestic_hot_water":["domestic hot","hot water","dhw","hw supply","water heater"],"electrical_power":["electrical","electric","power","conduit","emt","cablesegment","cablecarrier","cable","trunking","panelboard","switchboard","receptacle","outlet","switchingdevice","socket","lighting","lightfixture","luminaire","downlight"],"elv_comms":["elv","data","telecom","cctv","security","audio","av","bms","nurse call"],"fire_protection":["fire","sprinkler","hose reel","wet riser","dry riser","hydrant","smoke","alarm"],"hydronic_hvac":["hydronic","heating","boiler","radiator","space heater","fcu","ahu","refrigerant","vrf","vrv","acmv","hvac"],"natural_gas":["natural gas","town gas","lpg","gas supply","fuel gas"],"sanitary_dwv":["sanitary","waste","soil","sewer","vent","dwv","toilet","urinal","sink","lavatory","tub","shower","floor trap"],"storm_drain":["storm drain","storm water","stormwater","rainwater","rwdp","roof drain","surface drain","storm"],"ventilation_duct":["supply air","return air","exhaust air","fresh air","airterminal","duct","diffuser","grille","fan","ventilation"]},"kind":"json","optional":true},"shape_tolerance_pct":{"default":3,"kind":"decimal","scale":1},"size_band_step_mm":{"default":25,"kind":"decimal","scale":1},"size_bands_mm":{"default":[20,32,50,80,100,150,200,300,500],"kind":"int","many":true},"variance_flag_pct":{"default":15,"kind":"decimal","scale":1}},"record_label":"record.name","unique":[{"fields":["code"],"import_key":true,"name":"unique_code"}]}'::jsonb);

-- step replace:history:schema:item_matrix (additive)
select fus_history_register('item_matrix','{"audit":true,"check":{"derived_needs_source":{"or":[{"quantity_basis":{"ne":"derived"}},{"derived_from":{"is_null":false},"ratio":{"gt":0}}]},"valid_carbon":{"carbon_factor":{"gte":0}},"valid_rate":{"unit_rate":{"gte":0}},"valid_recycled":{"or":[{"recycled_content_pct":{"is_null":true}},{"recycled_content_pct":{"gte":0,"lte":100}}]},"valid_size_range":{"or":[{"min_size_mm":{"is_null":true}},{"max_size_mm":{"is_null":true}},{"min_size_mm":{"lte":{"field":"max_size_mm"}}}]},"valid_waste":{"waste_factor_pct":{"gte":0,"lte":100}}},"fields":{"active":{"default":true,"kind":"bool"},"carbon_factor":{"default":0,"kind":"decimal","scale":3},"carbon_stage":{"default":"a1_a3","kind":"enum","values":["a1_a3","a1_a5","a4_a5"]},"category":{"default":"bim_asset","kind":"enum","values":["bim_asset","additional_cost"]},"code":{"kind":"text"},"currency":{"default":"SGD","kind":"currency"},"derived_from":{"kind":"text","optional":true},"discipline":{"default":"mep","kind":"enum","values":["architecture","structural","mep","civil","preliminaries","general"]},"epd_reference":{"kind":"text","optional":true},"ifc_classes":{"kind":"text","many":true,"optional":true},"insulated":{"default":"any","kind":"enum","values":["any","insulated","uninsulated"]},"match_keywords":{"kind":"text","many":true,"optional":true},"max_size_mm":{"kind":"decimal","optional":true,"scale":1},"min_size_mm":{"kind":"decimal","optional":true,"scale":1},"name":{"kind":"text"},"notes":{"kind":"text","optional":true},"quantity_basis":{"default":"count","kind":"enum","values":["count","length","area","volume","weight","lump_sum","pct_of_bim","derived"]},"rate_basis":{"default":"benchmark","kind":"enum","values":["tender","benchmark","subcon_quote","assumption"]},"ratio":{"kind":"decimal","optional":true,"scale":4},"recycled_content_pct":{"kind":"decimal","optional":true,"scale":1},"stands_in_for":{"kind":"text","optional":true},"system_services":{"kind":"text","many":true,"optional":true},"topology_mode":{"default":"auto","kind":"enum","values":["auto","discontiguous","contiguous_linear","contiguous_planar"]},"trade_specialty":{"default":"general","kind":"enum","values":["general","civil_earthworks","piling","structural","roofing","facade","waterproofing","flooring","finishing","mne","electrical","plumbing","hvac","fire_protection","elv_security","landscaping"]},"unit":{"default":"ea","kind":"enum","values":["ea","m","m2","m3","kg","ls","month","pct"]},"unit_rate":{"currency":"currency","default":0,"kind":"money"},"validity":{"kind":"period","of":"date","optional":true},"waste_factor_pct":{"default":0,"kind":"decimal","scale":1}},"indexes":[{"on":["category","active"]}],"record_label":"record.code + '' · '' + record.name","search":{"text":["code","name","notes"]},"unique":[{"fields":["code"],"import_key":true,"name":"code"}]}'::jsonb);

-- step replace:history:schema:projects (additive)
select fus_history_register('projects','{"audit":true,"check":{"valid_bim_error":{"or":[{"bim_error":{"is_null":false},"bim_status":{"eq":"failed"}},{"bim_error":{"is_null":true},"bim_status":{"ne":"failed"}}]},"valid_bim_idle":{"or":[{"bim_file":{"is_null":false}},{"bim_takeoff":{"is_null":false}},{"bim_status":{"eq":"idle"}}]},"valid_gfa":{"or":[{"gfa_m2":{"is_null":true}},{"gfa_m2":{"gt":0}}]}},"fields":{"active_contract_count":{"kind":"count","of":"contracts","where":{"status":{"in":["under_review","active"]}}},"address":{"kind":"text","optional":true},"autodesk_project_id":{"kind":"text","optional":true},"bca_project_ref":{"kind":"text","optional":true},"bep_version":{"kind":"text","optional":true},"bim_compliance":{"kind":"json","optional":true,"shape":{"fields":{"checked_at":{"kind":"text"},"fail_count":{"kind":"int"},"findings":{"fields":{"actual":{"kind":"text"},"affected_count":{"kind":"int"},"authority":{"kind":"enum","values":["corenet_x","bca","scdf","pub","ura","company_sop"]},"clause_ref":{"kind":"text","optional":true},"expected":{"kind":"text"},"remediation":{"kind":"text","optional":true},"rule_code":{"kind":"text"},"rule_name":{"kind":"text"},"sample_express_ids":{"kind":"int","many":true,"optional":true},"severity":{"kind":"enum","values":["error","warning","info"]},"status":{"kind":"enum","values":["pass","warning","fail"]}},"kind":"object","many":true},"pass_count":{"kind":"int"},"score_pct":{"kind":"int"},"total_rules":{"kind":"int"},"warn_count":{"kind":"int"}},"kind":"object"}},"bim_error":{"hidden":true,"kind":"text","optional":true},"bim_file":{"accept":["*/*"],"kind":"file","max":"250MiB","optional":true},"bim_manager":{"kind":"text","optional":true},"bim_revision":{"hidden":true,"kind":"text","optional":true},"bim_status":{"default":"idle","kind":"enum","values":["idle","pending_takeoff","analyzing","awaiting_review","ready","failed"]},"bim_summary":{"kind":"json","optional":true,"shape":{"fields":{"analyzed_at":{"kind":"text"},"asset_count":{"kind":"int"},"asset_signatures":{"kind":"text","many":true,"optional":true},"dropped_duplicates":{"kind":"int","optional":true},"multi_storey_splits":{"kind":"int","optional":true},"propagated_services":{"kind":"int","optional":true},"schema":{"kind":"text"},"storey_count":{"kind":"int"},"storeys":{"kind":"text","many":true},"upgraded_classes":{"kind":"int","optional":true}},"kind":"object"}},"bim_takeoff":{"accept":["application/json"],"hidden":true,"kind":"file","max":"16MiB","optional":true},"bim_takeoff_views":{"accept":["image/jpeg"],"hidden":true,"kind":"file","many":true,"max":"1MiB","optional":true},"bim_version":{"kind":"text","optional":true},"building_typology":{"kind":"enum","optional":true,"values":["residential","non_residential","industrial"]},"client_id":{"inverse":"client_projects","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"conquas_band_target":{"kind":"text","optional":true},"currency":{"default":"SGD","kind":"currency"},"description":{"format":"markdown","kind":"text","optional":true},"gfa_m2":{"kind":"decimal","optional":true,"scale":2},"green_mark_target":{"kind":"enum","optional":true,"values":["certified","gold_plus","platinum","sle","ze"]},"location":{"kind":"point","optional":true},"open_document_count":{"kind":"count","of":"commercial_documents","where":{"status":{"in":["issued","verified","certified","disputed"]}}},"open_task_count":{"kind":"count","of":"tasks","where":{"status":{"in":["todo","in_progress","blocked"]}}},"project_manager":{"kind":"ref","optional":true,"to":"sys_user"},"project_name":{"kind":"text"},"project_number":{"kind":"text","optional":true},"project_role":{"default":"main_contractor","kind":"enum","values":["main_contractor","subcontractor","specialist_contractor"]},"qualified_person":{"kind":"text","optional":true},"schedule_range":{"kind":"period","of":"date","optional":true},"status":{"initial":"active","kind":"state","states":{"active":{"to":["tendering","on_hold","defects_liability","complete","cancelled"]},"cancelled":{"to":["tendering","active"]},"complete":{"to":["defects_liability"]},"defects_liability":{"to":["complete","active"]},"on_hold":{"to":["active","cancelled"]},"tendering":{"to":["active","cancelled"]}}},"submission_gateway":{"kind":"enum","optional":true,"values":["design","piling","construction","completion"]},"sustainability_assessor":{"kind":"text","optional":true},"zones":{"kind":"custom","of":"project_zones","optional":true}},"record_label":"record.project_number != null ? record.project_number + '' · '' + record.project_name : record.project_name","search":{"text":["project_name","project_number"]},"unique":[{"fields":["project_number"],"name":"project_number"}]}'::jsonb);

-- step replace:history:schema:commercial_documents (additive)
select fus_history_register('commercial_documents','{"audit":true,"check":{"non_negative_retention":{"retention_amount":{"gte":0}},"non_negative_subtotal":{"or":[{"doc_type":{"eq":"credit_note"}},{"subtotal":{"gte":0}}]},"valid_tax_rate":{"tax_rate":{"gte":0,"lte":100}}},"fields":{"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"certified_amount":{"currency":"currency","kind":"money","optional":true},"contact_id":{"inverse":"commercial_documents","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"contract_id":{"inverse":"commercial_documents","kind":"ref","on_delete":"set_null","optional":true,"to":"contracts"},"currency":{"default":"SGD","kind":"currency"},"delivery_date":{"kind":"date","optional":true},"description":{"format":"markdown","kind":"text","optional":true},"direction":{"default":"outflow","kind":"enum","values":["inflow","outflow"]},"doc_type":{"default":"invoice","kind":"enum","values":["purchase_order","delivery_order","invoice","progress_claim","credit_note"]},"document_number":{"kind":"seq","pattern":"DOC-{yyyy}-{000}","per":["project_id"]},"due_date":{"kind":"date","optional":true},"external_reference":{"kind":"text","optional":true},"issue_date":{"default":{"var":"today"},"kind":"date","optional":true},"lines":{"kind":"custom","of":"priced_lines","optional":true},"match_notes":{"kind":"text","optional":true},"match_status":{"default":"unmatched","kind":"enum","values":["unmatched","partial","matched","variance"]},"net_amount":{"currency":"currency","default":0,"kind":"money"},"paid_date":{"kind":"date","optional":true},"parent_document_id":{"inverse":"linked_documents","kind":"ref","on_delete":"set_null","optional":true,"to":"commercial_documents"},"project_id":{"inverse":"commercial_documents","kind":"ref","owned":true,"to":"projects"},"retention_amount":{"currency":"currency","default":0,"kind":"money"},"source_message_id":{"inverse":"commercial_documents","kind":"ref","on_delete":"set_null","optional":true,"to":"project_messages"},"status":{"initial":"draft","kind":"state","states":{"cancelled":{"to":[]},"certified":{"to":["paid","disputed"]},"disputed":{"to":["draft","issued","verified","cancelled"]},"draft":{"to":["issued","cancelled"]},"issued":{"to":["verified","certified","paid","disputed","cancelled"]},"paid":{"to":[]},"verified":{"to":["certified","paid","disputed"]}}},"subtotal":{"currency":"currency","default":0,"kind":"money"},"tax_amount":{"currency":"currency","default":0,"kind":"money"},"tax_rate":{"default":9,"kind":"decimal","scale":2},"total_amount":{"currency":"currency","default":0,"kind":"money"}},"indexes":[{"on":["project_id","doc_type","direction","status"]}],"locks":{"certified_locked":{"except":["status","paid_date","match_status","match_notes","attachments"],"where":{"status":{"eq":"certified"}}},"issued_locked":{"except":["status","certified_amount","net_amount","delivery_date","paid_date","match_status","match_notes","attachments"],"where":{"status":{"in":["issued","verified"]}}},"settled_locked":{"except":["match_status","match_notes","attachments"],"where":{"status":{"in":["paid","cancelled"]}}}},"record_label":"record.external_reference != null ? record.document_number + '' · '' + record.external_reference : record.document_number","search":{"text":["document_number","external_reference","description"]}}'::jsonb);

-- step replace:history:schema:cost_estimates (additive)
select fus_history_register('cost_estimates','{"audit":true,"check":{"valid_contingency":{"contingency_pct":{"gte":0,"lte":100}}},"fields":{"analyzed_at":{"kind":"instant","optional":true},"bim_asset_count":{"default":0,"kind":"int","min":0},"bim_assets":{"kind":"custom","of":"bim_takeoff","optional":true},"bim_revision":{"hidden":true,"kind":"text","optional":true},"bim_subtotal":{"currency":"currency","default":0,"kind":"money"},"carbon_total":{"default":0,"kind":"decimal","scale":2},"classified_asset_count":{"default":0,"kind":"int","min":0},"contingency_amount":{"currency":"currency","default":0,"kind":"money"},"contingency_pct":{"default":5,"kind":"decimal","scale":2},"currency":{"default":"SGD","kind":"currency"},"estimate_number":{"kind":"seq","pattern":"EST-{yyyy}-{000}","per":["project_id"]},"notes":{"format":"markdown","kind":"text","optional":true},"project_id":{"inverse":"cost_estimates","kind":"ref","owned":true,"to":"projects"},"status":{"initial":"draft","kind":"state","states":{"baselined":{"to":["draft","void"]},"draft":{"to":["reviewed","baselined","void"]},"reviewed":{"to":["baselined","draft","void"]},"void":{"to":["draft"]}}},"title":{"kind":"text"},"total_estimate":{"currency":"currency","default":0,"kind":"money"},"unmatched_asset_count":{"default":0,"kind":"int","min":0}},"indexes":[{"on":["project_id","status"]}],"locks":{"baselined_locked":{"except":["status","notes"],"where":{"status":{"eq":"baselined"}}}},"record_label":"record.estimate_number != null ? record.estimate_number + '' · '' + record.title : record.title","search":{"text":["estimate_number","title","notes"]},"unique":[{"fields":["project_id"],"name":"one_per_project"}]}'::jsonb);

-- step replace:history:schema:sustainability_logs (additive)
select fus_history_register('sustainability_logs','{"audit":true,"check":{"non_negative_energy":{"diesel_litres":{"gte":0},"electricity_kwh":{"gte":0},"transport_tco2e":{"gte":0}},"non_negative_water_waste":{"newater_m3":{"gte":0},"waste_diverted_t":{"gte":0},"waste_generated_t":{"gte":0},"waste_hazardous_t":{"gte":0},"water_m3":{"gte":0}},"valid_newater_portion":{"newater_m3":{"lte":{"field":"water_m3"}}},"valid_waste_diverted":{"waste_diverted_t":{"lte":{"field":"waste_generated_t"}}},"valid_waste_hazardous":{"waste_hazardous_t":{"lte":{"field":"waste_generated_t"}}}},"fields":{"diesel_litres":{"default":0,"kind":"decimal","scale":2},"electricity_kwh":{"default":0,"kind":"decimal","scale":2},"newater_m3":{"default":0,"kind":"decimal","scale":2},"notes":{"kind":"text","optional":true},"project_id":{"inverse":"sustainability_logs","kind":"ref","owned":true,"to":"projects"},"reporting_period":{"kind":"period","of":"date"},"transport_tco2e":{"default":0,"kind":"decimal","scale":3},"waste_diverted_t":{"default":0,"kind":"decimal","scale":2},"waste_generated_t":{"default":0,"kind":"decimal","scale":2},"waste_hazardous_t":{"default":0,"kind":"decimal","scale":2},"water_m3":{"default":0,"kind":"decimal","scale":2}},"indexes":[{"on":["project_id"]}],"record_label":"record.reporting_period != null ? record.reporting_period.from + (record.reporting_period.to != null ? '' – '' + record.reporting_period.to : '''') : ''Site log''"}'::jsonb);

-- step replace:history:schema:report_templates (additive)
select fus_history_register('report_templates','{"audit":true,"fields":{"body":{"default":"{report}","kind":"text"},"company_stamp":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"kind":{"kind":"enum","values":["sustainability_report","compliance_report"]},"letterhead":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"locale":{"default":"en","kind":"enum","values":["en","zh"]},"print_layout":{"accept":["text/html"],"kind":"file","max":"3MiB","optional":true},"published_at":{"kind":"instant","optional":true},"standard_ref":{"kind":"text","optional":true},"status":{"initial":"draft","kind":"state","states":{"draft":{"to":["published"]},"published":{}}},"title":{"kind":"text"},"version":{"kind":"text"}},"locks":{"published":{"where":{"status":{"eq":"published"}}}},"record_label":"record.title + '' (v'' + record.version + '')''","search":{"text":["title","standard_ref"]},"unique":[{"fields":["kind","locale","version"],"name":"unique_version"}]}'::jsonb);

-- step replace:default:bim_settings.material_densities (additive)
-- operational risk: access-exclusive-lock
alter table "bim_settings" alter column "material_densities" set default '{"aluminium":2700,"copper":8960,"galvanised steel":7850,"stainless steel":7930,"steel":7850}'::jsonb;

-- step data:bim_settings.material_densities (data)
-- hazard: the shape of bim_settings.material_densities changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over bim_settings); the check below counts the rows the new shape still refuses.
-- step check:bim_settings.material_densities (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "bim_settings" where "material_densities" is not null and store_json_valid("material_densities", ''{"default":{"aluminium":2700,"copper":8960,"galvanised steel":7850,"stainless steel":7930,"steel":7850},"kind":"json","optional":true}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of bim_settings.material_densities refuses % existing row(s)', n; end if;
end $store$;

-- step check:projects.bim_summary (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "projects" where "bim_summary" is not null and store_json_valid("bim_summary", ''{"kind":"json","optional":true,"shape":{"fields":{"analyzed_at":{"kind":"text"},"asset_count":{"kind":"int"},"asset_signatures":{"kind":"text","many":true,"optional":true},"dropped_duplicates":{"kind":"int","optional":true},"multi_storey_splits":{"kind":"int","optional":true},"propagated_services":{"kind":"int","optional":true},"schema":{"kind":"text"},"storey_count":{"kind":"int"},"storeys":{"kind":"text","many":true},"upgraded_classes":{"kind":"int","optional":true}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of projects.bim_summary refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:projects.bim_status (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where "bim_status" is null' into n;
	if n > 0 then raise exception 'notNull:projects.bim_status refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" alter column "bim_status" set not null;

-- step create:constraint:bim_settings.bim_settings__ck__7c3c0b9f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "bim_settings" where (("material_densities" is null or store_json_valid("material_densities", ''{"default":{"aluminium":2700,"copper":8960,"galvanised steel":7850,"stainless steel":7930,"steel":7850},"kind":"json","optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'bim_settings__ck__7c3c0b9f refuses % existing row(s)', n; end if;
end $store$;
alter table "bim_settings" add constraint "bim_settings__ck__7c3c0b9f" check (("material_densities" is null or store_json_valid("material_densities", '{"default":{"aluminium":2700,"copper":8960,"galvanised steel":7850,"stainless steel":7930,"steel":7850},"kind":"json","optional":true}'::jsonb) is true));

-- step create:constraint:bim_settings.bim_settings__ck__6b9c2678 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "bim_settings" where ((coalesce("connection_gap_tol_m" >= ''0''::numeric, false) and coalesce("duplicate_center_tol_m" >= ''0''::numeric, false) and coalesce("shape_tolerance_pct" >= ''0''::numeric, false) and coalesce("size_band_step_mm" >= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'bim_settings__ck__6b9c2678 refuses % existing row(s)', n; end if;
end $store$;
alter table "bim_settings" add constraint "bim_settings__ck__6b9c2678" check ((coalesce("connection_gap_tol_m" >= '0'::numeric, false) and coalesce("duplicate_center_tol_m" >= '0'::numeric, false) and coalesce("shape_tolerance_pct" >= '0'::numeric, false) and coalesce("size_band_step_mm" >= '0'::numeric, false)));

-- step create:constraint:item_matrix.item_matrix__ck__628a292e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "item_matrix" where (("min_size_mm" is null or "max_size_mm" is null or coalesce("min_size_mm" <= "max_size_mm", false))) is false' into n;
	if n > 0 then raise exception 'item_matrix__ck__628a292e refuses % existing row(s)', n; end if;
end $store$;
alter table "item_matrix" add constraint "item_matrix__ck__628a292e" check (("min_size_mm" is null or "max_size_mm" is null or coalesce("min_size_mm" <= "max_size_mm", false)));

-- step create:constraint:projects.projects__ck__895679cb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where ("bim_status" in (''idle'', ''pending_takeoff'', ''analyzing'', ''awaiting_review'', ''ready'', ''failed'')) is false' into n;
	if n > 0 then raise exception 'projects__ck__895679cb refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__895679cb" check ("bim_status" in ('idle', 'pending_takeoff', 'analyzing', 'awaiting_review', 'ready', 'failed'));

-- step create:constraint:projects.projects__ck__f2f3281a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where (("bim_summary" is null or store_json_valid("bim_summary", ''{"kind":"json","optional":true,"shape":{"fields":{"analyzed_at":{"kind":"text"},"asset_count":{"kind":"int"},"asset_signatures":{"kind":"text","many":true,"optional":true},"dropped_duplicates":{"kind":"int","optional":true},"multi_storey_splits":{"kind":"int","optional":true},"propagated_services":{"kind":"int","optional":true},"schema":{"kind":"text"},"storey_count":{"kind":"int"},"storeys":{"kind":"text","many":true},"upgraded_classes":{"kind":"int","optional":true}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'projects__ck__f2f3281a refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__f2f3281a" check (("bim_summary" is null or store_json_valid("bim_summary", '{"kind":"json","optional":true,"shape":{"fields":{"analyzed_at":{"kind":"text"},"asset_count":{"kind":"int"},"asset_signatures":{"kind":"text","many":true,"optional":true},"dropped_duplicates":{"kind":"int","optional":true},"multi_storey_splits":{"kind":"int","optional":true},"propagated_services":{"kind":"int","optional":true},"schema":{"kind":"text"},"storey_count":{"kind":"int"},"storeys":{"kind":"text","many":true},"upgraded_classes":{"kind":"int","optional":true}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:projects.projects__ck__4025338d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where ((("bim_error" is not null and coalesce("bim_status" = ''failed''::text, false)) or ("bim_error" is null and "bim_status" is distinct from ''failed''::text))) is false' into n;
	if n > 0 then raise exception 'projects__ck__4025338d refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__4025338d" check ((("bim_error" is not null and coalesce("bim_status" = 'failed'::text, false)) or ("bim_error" is null and "bim_status" is distinct from 'failed'::text)));

-- step create:constraint:projects.projects__ck__8e64faa4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where (("bim_file" is not null or "bim_takeoff" is not null or coalesce("bim_status" = ''idle''::text, false))) is false' into n;
	if n > 0 then raise exception 'projects__ck__8e64faa4 refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__8e64faa4" check (("bim_file" is not null or "bim_takeoff" is not null or coalesce("bim_status" = 'idle'::text, false)));

-- step create:constraint:sustainability_logs.sustainability_logs__ck__44f72659 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sustainability_logs" where ((coalesce("newater_m3" <= "water_m3", false))) is false' into n;
	if n > 0 then raise exception 'sustainability_logs__ck__44f72659 refuses % existing row(s)', n; end if;
end $store$;
alter table "sustainability_logs" add constraint "sustainability_logs__ck__44f72659" check ((coalesce("newater_m3" <= "water_m3", false)));

-- step create:constraint:sustainability_logs.sustainability_logs__ck__235df11c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sustainability_logs" where ((coalesce("waste_diverted_t" <= "waste_generated_t", false))) is false' into n;
	if n > 0 then raise exception 'sustainability_logs__ck__235df11c refuses % existing row(s)', n; end if;
end $store$;
alter table "sustainability_logs" add constraint "sustainability_logs__ck__235df11c" check ((coalesce("waste_diverted_t" <= "waste_generated_t", false)));

-- step create:constraint:sustainability_logs.sustainability_logs__ck__1d796487 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sustainability_logs" where ((coalesce("waste_hazardous_t" <= "waste_generated_t", false))) is false' into n;
	if n > 0 then raise exception 'sustainability_logs__ck__1d796487 refuses % existing row(s)', n; end if;
end $store$;
alter table "sustainability_logs" add constraint "sustainability_logs__ck__1d796487" check ((coalesce("waste_hazardous_t" <= "waste_generated_t", false)));

-- step create:constraint:report_templates.report_templates__uq__2063d264 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "report_templates" group by "kind", "locale", "version" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'report_templates__uq__2063d264 refuses % existing row(s)', n; end if;
end $store$;
alter table "report_templates" add constraint "report_templates__uq__2063d264" unique nulls not distinct ("kind", "locale", "version") deferrable initially immediate;

-- step replace:trigger:commercial_documents.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "commercial_documents" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"attachments":["attachments"],"certified_amount":["certified_amount"],"contact_id":["contact_id"],"contract_id":["contract_id"],"currency":["currency"],"delivery_date":["delivery_date"],"description":["description"],"direction":["direction"],"doc_type":["doc_type"],"due_date":["due_date"],"external_reference":["external_reference"],"issue_date":["issue_date"],"lines":["lines"],"match_notes":["match_notes"],"match_status":["match_status"],"net_amount":["net_amount"],"paid_date":["paid_date"],"parent_document_id":["parent_document_id"],"project_id":["project_id"],"retention_amount":["retention_amount"],"source_message_id":["source_message_id"],"status":["status"],"subtotal":["subtotal"],"tax_amount":["tax_amount"],"tax_rate":["tax_rate"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"commercial_documents__lock__37781230","except":["status","paid_date","match_status","match_notes","attachments"],"name":"certified_locked","sql":"(coalesce(t.\"status\" = ''certified''::text, false))"},{"constraint":"commercial_documents__lock__4e99efb3","except":["status","certified_amount","net_amount","delivery_date","paid_date","match_status","match_notes","attachments"],"name":"issued_locked","sql":"(coalesce(t.\"status\" = any(array[''issued''::text, ''verified''::text]::text[]), false))"},{"constraint":"commercial_documents__lock__76283211","except":["match_status","match_notes","attachments"],"name":"settled_locked","sql":"(coalesce(t.\"status\" = any(array[''paid''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"cancelled":{"to":[]},"certified":{"to":["paid","disputed"]},"disputed":{"to":["draft","issued","verified","cancelled"]},"draft":{"to":["issued","cancelled"]},"issued":{"to":["verified","certified","paid","disputed","cancelled"]},"paid":{"to":[]},"verified":{"to":["certified","paid","disputed"]}}}}}');

-- step replace:trigger:commercial_documents.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "commercial_documents" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"attachments":["attachments"],"certified_amount":["certified_amount"],"contact_id":["contact_id"],"contract_id":["contract_id"],"currency":["currency"],"delivery_date":["delivery_date"],"description":["description"],"direction":["direction"],"doc_type":["doc_type"],"due_date":["due_date"],"external_reference":["external_reference"],"issue_date":["issue_date"],"lines":["lines"],"match_notes":["match_notes"],"match_status":["match_status"],"net_amount":["net_amount"],"paid_date":["paid_date"],"parent_document_id":["parent_document_id"],"project_id":["project_id"],"retention_amount":["retention_amount"],"source_message_id":["source_message_id"],"status":["status"],"subtotal":["subtotal"],"tax_amount":["tax_amount"],"tax_rate":["tax_rate"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"commercial_documents__lock__37781230","except":["status","paid_date","match_status","match_notes","attachments"],"name":"certified_locked","sql":"(coalesce(t.\"status\" = ''certified''::text, false))"},{"constraint":"commercial_documents__lock__4e99efb3","except":["status","certified_amount","net_amount","delivery_date","paid_date","match_status","match_notes","attachments"],"name":"issued_locked","sql":"(coalesce(t.\"status\" = any(array[''issued''::text, ''verified''::text]::text[]), false))"},{"constraint":"commercial_documents__lock__76283211","except":["match_status","match_notes","attachments"],"name":"settled_locked","sql":"(coalesce(t.\"status\" = any(array[''paid''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"cancelled":{"to":[]},"certified":{"to":["paid","disputed"]},"disputed":{"to":["draft","issued","verified","cancelled"]},"draft":{"to":["issued","cancelled"]},"issued":{"to":["verified","certified","paid","disputed","cancelled"]},"paid":{"to":[]},"verified":{"to":["certified","paid","disputed"]}}}}}');

-- step replace:trigger:cost_estimates.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "cost_estimates" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"analyzed_at":["analyzed_at"],"bim_asset_count":["bim_asset_count"],"bim_assets":["bim_assets"],"bim_revision":["bim_revision"],"bim_subtotal":["bim_subtotal"],"carbon_total":["carbon_total"],"classified_asset_count":["classified_asset_count"],"contingency_amount":["contingency_amount"],"contingency_pct":["contingency_pct"],"currency":["currency"],"notes":["notes"],"project_id":["project_id"],"status":["status"],"title":["title"],"total_estimate":["total_estimate"],"unmatched_asset_count":["unmatched_asset_count"]},"key":["id"],"locks":[{"constraint":"cost_estimates__lock__941d020e","except":["status","notes"],"name":"baselined_locked","sql":"(coalesce(t.\"status\" = ''baselined''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"baselined":{"to":["draft","void"]},"draft":{"to":["reviewed","baselined","void"]},"reviewed":{"to":["baselined","draft","void"]},"void":{"to":["draft"]}}}}}');

-- step replace:trigger:cost_estimates.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "cost_estimates" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"analyzed_at":["analyzed_at"],"bim_asset_count":["bim_asset_count"],"bim_assets":["bim_assets"],"bim_revision":["bim_revision"],"bim_subtotal":["bim_subtotal"],"carbon_total":["carbon_total"],"classified_asset_count":["classified_asset_count"],"contingency_amount":["contingency_amount"],"contingency_pct":["contingency_pct"],"currency":["currency"],"notes":["notes"],"project_id":["project_id"],"status":["status"],"title":["title"],"total_estimate":["total_estimate"],"unmatched_asset_count":["unmatched_asset_count"]},"key":["id"],"locks":[{"constraint":"cost_estimates__lock__941d020e","except":["status","notes"],"name":"baselined_locked","sql":"(coalesce(t.\"status\" = ''baselined''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"baselined":{"to":["draft","void"]},"draft":{"to":["reviewed","baselined","void"]},"reviewed":{"to":["baselined","draft","void"]},"void":{"to":["draft"]}}}}}');
