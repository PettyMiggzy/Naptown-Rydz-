-- A rider who cancels after the 2-minute grace period, while the driver is on the way, now pays
-- the driver at least their minimum fare. $5.00 less the 45¢ card fee leaves the driver $4.55,
-- above driver_min_cents ($4.50). Same amount as the no-show fee. Cancelling is still free in the
-- first 2 minutes after a driver accepts, or when the driver isn't heading to the pickup.
alter table public.platform_config alter column rider_late_cancel_fee_cents set default 500;
update public.platform_config set rider_late_cancel_fee_cents = 500 where rider_late_cancel_fee_cents = 0;
