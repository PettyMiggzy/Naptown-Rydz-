-- pg_cron runs close_stale_sessions() and cancel_ghost_trips() on a schedule, and pg_net lets
-- the payment-worker cron job call its Edge Function (see README, "Setting up Stripe").
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
