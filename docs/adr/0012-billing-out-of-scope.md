# ADR-0012: Billing is out of scope for the boilerplate

- **Status**: Accepted
- **Date**: 2026-12-10
- **Supersedes**: [ADR-0003](0003-billing-provider-port.md)

## Context

ADR-0003 described a billing design: an internal plan catalog, a subscription state machine and
a `PaymentProviderPort` with SePay, Stripe and Paddle adapters. None of it was built. The code has
no payment port, no plan or subscription table, no webhook ingest and no entitlement check. The only
trace is the `billing` system role in `libs/shared/src/lib/permissions.ts`.

An accepted ADR with no code tells a reader that a feature exists. Billing rules also depend on
the product, the market and the payment provider, so one design cannot fit every fork.

## Decision

Billing is not part of the boilerplate. The repository ships no billing module, no payment
provider adapter and no entitlement gate. ADR-0003 stays in the repository only as a record of
the reasoning. It is not a plan.

The `billing` system role stays. It is a permission grouping that a fork can use for its own
billing surface, and removing it is a data migration for any deployment that assigned it.

A fork that adds billing writes its own ADR. ADR-0003 is a valid starting point for that ADR.

## Consequences

- The section 6 entitlement gate of ADR-0002 stays unbuilt. `PermissionGuard` checks
  permissions only.
- The documentation does not describe billing as a feature.
- A fork that needs billing owns the full design: tables, provider adapters, webhook idempotency
  and the entitlement check.

## Alternatives rejected

- **Build the ADR-0003 design.** It adds a large surface that most forks replace, and the provider
  choice is specific to one market.
- **Keep ADR-0003 as Accepted.** It describes code that does not exist, which misleads readers.
- **Delete ADR-0003.** ADRs are immutable once accepted. Supersede them instead, so the reasoning
  stays available.
