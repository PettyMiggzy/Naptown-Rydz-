-- Founding Driver by sign-up date, not market status: Indiana is already LIVE in the database
-- (so drivers can onboard and pay for screening) well before the public launch.
-- A driver is a Founding Driver if they signed up before founding_driver_until.
-- NULL means the window is still open: set it to the launch date (per market via
-- markets.config_overrides if states launch at different times).

alter table public.platform_config add column founding_driver_until timestamptz;

create or replace function public._driver_profile_rewards_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_until timestamptz := (public._cfg(new.home_market_id)).founding_driver_until;
begin
  if tg_op = 'INSERT' then
    new.founding_driver := v_until is null or now() < v_until;
  end if;
  if new.referral_code is null then new.referral_code := public._new_referral_code(); end if;
  return new;
end $$;

-- Everyone who has signed up so far did so before launch.
update public.driver_profiles set founding_driver = true;
