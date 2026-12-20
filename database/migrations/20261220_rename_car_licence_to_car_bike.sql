-- Update the display name & description of the CAR_LICENCE course to Car + Bike
-- Keeps the existing enum code 'CAR_LICENCE' intact so existing enrollments and invoices remain linked.
UPDATE courses
SET
  name = 'Car + Bike Complete Package',
  description = 'Everything in Car Learner plus bike riding training, RTO licence forms, driving test booking, and school vehicle on test day (₹10,500 total base before GST on school fee).'
WHERE code = 'CAR_LICENCE';
