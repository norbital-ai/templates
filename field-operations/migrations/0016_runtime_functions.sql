-- 0016_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

drop index if exists "job_assignments__ix__cad2a484";

create index "job_assignments__ix__c95879a4" on "job_assignments" ("id") where (("description" ~ '\S' and not coalesce("fus_i18n" ? 'description', false)) or ("nature" ~ '\S' and not coalesce("fus_i18n" ? 'nature', false)) or ("summary" ~ '\S' and not coalesce("fus_i18n" ? 'summary', false)) or ("title" ~ '\S' and not coalesce("fus_i18n" ? 'title', false)));

drop trigger if exists "store_i18n" on "job_assignments";

create trigger store_i18n before update of "description", "nature", "summary", "title" on "job_assignments" for each row execute function "job_assignments__i18n__28158d9d"();
