-- A partial set of priced turn receipts cannot attest the entire task's cost.
ALTER TABLE eval_trace.tasks ADD COLUMN accounting_complete boolean NOT NULL DEFAULT false;
