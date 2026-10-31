-- Create the dish-images storage bucket (previously created manually).
insert into storage.buckets (id, name, public)
values ('dish-images', 'dish-images', true)
on conflict (id) do nothing;

-- Public read for customer menu images. Uploads go through the service key
-- (adminActions.uploadDishImage) which bypasses RLS.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Public read dish images'
  ) then
    create policy "Public read dish images"
      on storage.objects for select
      using (bucket_id = 'dish-images');
  end if;
end $$;
