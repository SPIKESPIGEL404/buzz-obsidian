---
aliases: [结算服务, settlement]
tags: [service]
---
# Settlement Service

Settlement Service batches card payouts every night at 02:00 UTC and reconciles them against the ledger.

## Ownership
Owned by the payments platform team. See [[Oncall Rotation]] for who is on call this week.

## Known issues
- Retries on timeout can double-post a payout if the ledger write succeeded. Tracked in #payments.

```
Example config, not a link: [[Not A Real Note]]
```
