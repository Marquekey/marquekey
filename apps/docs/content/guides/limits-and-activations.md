---
title: Limits and activations
description: How instance limits work, what happens at the limit and how a customer frees a slot.
---

A license can limit the number of instances that run at once.

## Hard for new, soft for existing

Reaching the limit blocks new activations with `instance_limit_reached`. Instances that are already active keep working, so lowering a limit never breaks a running customer.

## Freeing a slot

The customer deactivates an instance from the app, or from the portal. You can also deactivate an activation from the dashboard or with `marquekey api activations deactivate`.

## Restore and takeover

A restored machine keeps its identity with a higher `epoch`. If the same identity is active somewhere else, activation answers `takeover_required` and the person confirms to take the slot over.
