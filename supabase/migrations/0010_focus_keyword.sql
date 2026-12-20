-- The focus keyword for an article. The article must use it in the second paragraph of Final Thoughts.
alter table public.sessions add column if not exists keyword text;
