---
title: Usage-based billing
description: How Marquekey measures a counter your product reports, how it charges the usage when the license renews and what the report does and does not guarantee.
---

Usage-based billing renews a license charging what the customer used. Your product reports counters, for example `servers` or `seats`. Marquekey measures the highest value of each period and charges the part above what the plan includes when the subscription renews.

Measuring is available in every edition. Putting a price on a meter, charging through Stripe, overrides, disputes and the charge preview need the `usage.metering` capability. Without it you still get the periods, the charts, the alerts and the export.

## How it works

1. You create a meter for a counter key, for example `servers`, with the units it includes and a price per extra unit.
2. Your product reports the counter. See the [reportUsage quickstart](/usage-billing/report-usage).
3. Marquekey keeps one period per license and meter. With a subscription the period is the billing period of the subscription. Without one it is the calendar month in UTC.
4. At the end of the period Marquekey charges what the customer used above what was included and paid in advance.

## What is measured

- For each UTC day and each activation of the license, Marquekey takes the highest value reported that day.
- The value of the day is the sum across activations. Five instances with 10 servers each use 50.
- An instance that stops reporting keeps its last value for `metering.staleAfterDays` days and then counts as 0. A deactivated instance counts until the day before it was deactivated, so moving an instance to another machine does not count twice.
- The value of the period is the highest value of its days. This is the observed maximum.
- If you set an override, the charge uses it and the observed maximum stays visible.

A counter without a meter is reported and can raise alerts, but it is never charged.

## Included, prepaid and extra units

- Included units come from the limit of the plan with the same key, or from the default included units of the meter, or 0. They are frozen when the period opens.
- Prepaid units are the quantity that was billed for the period in the renewal invoice. A prepaid quantity is optional.
- Extra units are `max(0, value - included - prepaid)`.
- The price per unit of the period is frozen when the period opens, with the discount and the months of the interval of the subscription. Prepaid and extra units cost the same per unit.

A meter and a limit with the same key can live together. The product applies the limit and the meter charges what went above. If you want to let the customer use more and charge later, do not put the limit in the plan.

## When it is charged

When the subscription renews, the period that ends is closed with a value that does not change afterwards.

- **Grace.** A period stays in `closing` for `metering.lateReportGraceHours` after it ends, so instances that were offline for some hours can still report. The default is 48 hours. The value is fixed when the grace ends.
- **Separate invoice.** With a grace above 0, or with an open dispute, the extra units are charged in a separate invoice after the grace. This is the default.
- **Renewal invoice.** With the grace at 0 and no dispute, the extra units are added to the draft of the renewal invoice. If that invoice is not paid, it follows the renewal dunning of the subscription.
- **One invoice per meter.** A period belongs to one meter, so a license with two meters receives two separate invoices at each close. Grouping them is not supported.
- **Renewal.** Marquekey also adjusts the prepaid quantity of the new period to the observed maximum. A raise is charged in the same close. A drop applies from the next renewal and never refunds money.

The invoice of the extra units never changes the state of the license. If the customer does not pay it, the vendor gets a notice and the period is marked, and nothing is suspended. Only the prepaid quantity is part of the renewal and follows its dunning.

If Stripe fails, Marquekey retries every hour until the retry window ends. Then the period is `failed`, you get a notification and you can retry it. A failed period waits for the `usage.metering` license if it was removed. Its value stays in the export.

## A credit stays as a balance

When a prepaid adjustment is charged twice, Marquekey credits the duplicate with a Stripe credit note. If the invoice was already paid, the credit goes to the balance of the customer in Stripe and it is not a refund to the card.

Apart from that, Marquekey does not issue credit notes or refunds. After an invoice is issued, the dashboard links to it in Stripe so you refund or credit there.

## Preview

The customer sees the usage of the period in the portal when the portal shows usage: the daily chart, the included units, the prepaid and the extra units, and the projected charge. It says "Estimated" when no instance reported in the period and the license has an offline activation. The value of an estimated period follows `metering.offlinePolicy`: `carry_last` (the default) counts the last measured peak, and `skip` counts 0. A license that is online and stops reporting is not estimated: each instance keeps its last value for `metering.staleAfterDays` days and then counts as 0, and the anomalies below flag it. Managers also get a preview email a few days before the period ends, only when the projected charge is above 0.

## Overrides and disputes

- **Override.** You can set a value, higher or lower, with a reason. It is audited. You can remove it while the period is not invoiced or exported.
- **Dispute.** A manager of the customer writes a message from the portal. The period is marked, the vendor team is notified and an open dispute always moves the charge to a separate invoice. By default a dispute does not stop the close. You can turn on hold on dispute in the meter to wait for the resolution, up to `metering.disputeHoldHours`.

## Licenses without a subscription

Perpetual licenses and licenses sold without Stripe get the same periods, by calendar month, and close as exported. The export gives one row per license, meter and period with the observed maximum, the override, the extra units and the calculated charge, so you invoice outside Marquekey. A license without the `usage.metering` capability behind it is exported too.

## What the report guarantees

The report comes from an activated instance of that license:

- **Origin.** The heartbeat and the refresh are signed with the key of the instance, and so is an offline request.
- **Integrity.** The body is part of the signature.
- **No repetition.** Each request has a single use nonce and a time later than the previous signed request. An offline request is processed once.

## What the report does not guarantee

Marquekey cannot know that the number is true. Your product runs on the machine of the customer, who can modify it or block the heartbeat. Protecting the binary is outside the scope of Marquekey. Metering is trust but verify, like in any on-premises software.

Marquekey flags these anomalies without cutting anything:

- a drop of the daily total bigger than `metering.anomalyDropPercent` followed by a rise inside the same period;
- instances that refresh the license but stop sending the counter for more than `metering.staleAfterDays` days;
- a counter below a floor that you declared for the meter;
- reports of an activation with an `epoch` in conflict.

You decide what to do: set an override, talk to the customer or not renew. Marquekey never suspends a license because of an anomaly.

## Offline usage

Offline activation and refresh requests carry the counters too. The minimal QR request does not, so a license that renews only through QR is always shown as "Estimated". A report that arrives after the period was invoiced is stored but does not change that period. The period card shows "Late report" when reports arrived after the end of the period plus the grace that is set now.

## Next

- [Report usage from your product](/usage-billing/report-usage)
- [Limits and activations](/guides/limits-and-activations)
- [Stripe and subscriptions](/selling/stripe)
