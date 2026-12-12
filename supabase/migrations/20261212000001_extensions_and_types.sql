-- Naptown Rydz: extensions and enum types.
-- PostGIS lives in the `extensions` schema (Supabase convention); every function sets
-- search_path to `public, extensions` so geography/ST_* resolve.

create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create type public.driver_status as enum ('PENDING', 'APPROVED', 'SUSPENDED', 'REJECTED');

create type public.background_check_status as enum
  ('NOT_STARTED', 'PENDING', 'CLEAR', 'CONSIDER', 'SUSPENDED', 'FAILED');

create type public.document_kind as enum
  ('DRIVERS_LICENSE', 'PERSONAL_AUTO_INSURANCE', 'VEHICLE_REGISTRATION', 'VEHICLE_INSPECTION', 'PROFILE_PHOTO');

create type public.document_status as enum ('PENDING', 'ACCEPTED', 'REJECTED');

create type public.ride_request_status as enum ('OPEN', 'ACCEPTED', 'CANCELLED', 'EXPIRED');

create type public.bid_status as enum ('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'EXPIRED');

create type public.trip_status as enum
  ('ACCEPTED', 'ARRIVED_AT_PICKUP', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

create type public.payment_status as enum
  ('NONE', 'AUTHORIZED', 'CAPTURE_PENDING', 'CAPTURED', 'CANCELED', 'FAILED');

create type public.subscription_audience as enum ('DRIVER', 'RIDER');

-- Mirrors Stripe subscription statuses.
create type public.subscription_status as enum
  ('trialing', 'active', 'past_due', 'canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused');
