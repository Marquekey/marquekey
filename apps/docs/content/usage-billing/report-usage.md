---
title: Report usage quickstart
description: Report a counter from your product with reportUsage so Marquekey can measure and charge it.
---

Your product reports counters with `reportUsage`. The SDK keeps them in memory and sends them with the next heartbeat or refresh, signed with the key of the instance. See [Usage-based billing](/usage-billing/overview) for what Marquekey does with them.

## Before you start

- Create a meter for the counter in the dashboard, under the product. The key of the meter is the key you report. A counter without a meter is not charged (see [what is measured](/usage-billing/overview#what-is-measured)).
- A counter key starts with a lowercase letter and may use letters, digits, `-`, `_` and up to three dotted segments.
- A value is a whole number of 0 or more. A value that is not valid is ignored.
- One report carries up to 32 counters.

## TypeScript

```ts test
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
});

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}

license.reportUsage({ seats: 4 });
await license.refresh();
```

```ts test hidden
if (license.state !== "valid") {
  throw new Error(`unexpected license: ${license.state}`);
}
```

- `reportUsage` does not touch the network and never throws. Calling it again with the same key replaces the pending value.
- With `autoRefresh` on, the default in TypeScript, the SDK sends the counters in the background with each heartbeat. Call `refresh` only if you want to send them right away.
- If the request fails, the counters stay and go with the next one.

## Go

```go test file=license.go
package main

import (
	"context"

	marquekey "marquekey.com/go"
)

func loadLicense(ctx context.Context) (*marquekey.License, error) {
	return marquekey.Load(ctx, marquekey.Config{
		Product:      "prod_dev",
		PublicKeys:   []string{""},
		DevPublicKey: devPublicKey,
		Server:       "http://127.0.0.1:4242",
		AutoRefresh:  true,
	})
}
```

In Go the heartbeat runs only with `AutoRefresh: true`, which is why the example sets it. Without it, call `Refresh` after `ReportUsage`, as `reportSeats` does below.

```go test file=report.go
package main

import (
	"context"

	marquekey "marquekey.com/go"
)

func reportSeats(ctx context.Context, license *marquekey.License, seats int64) error {
	license.ReportUsage(map[marquekey.LimitKey]int64{"seats": seats})
	return license.Refresh(ctx, "usage")
}
```

```go test hidden file=report_test.go
package main

import (
	"context"
	"os"
	"testing"

	marquekey "marquekey.com/go"
)

func TestReportUsage(t *testing.T) {
	ctx := context.Background()
	license, err := loadLicense(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer license.Close()
	if key := os.Getenv("LICENSE_KEY"); key != "" {
		if err := license.Activate(ctx, key); err != nil {
			t.Fatal(err)
		}
	}
	if err := reportSeats(ctx, license, 4); err != nil {
		t.Fatal(err)
	}
	if license.State() != marquekey.StateValid {
		t.Fatalf("state %s", license.State())
	}
}
```

## Check it

1. Run your product against `marquekey dev` or a test mode server.
2. In the dashboard open the license and the Usage tab. The daily chart shows the value after the next rollup, which runs every hour.

## What to report

Report the current value of what you charge for, for example the number of servers in use. Marquekey takes the highest value of each day and the highest day of the period, so reporting often costs nothing extra. Do not accumulate: a counter that only grows will charge the same as its peak.

## Next

- [Usage-based billing](/usage-billing/overview)
- [SDK error codes](/errors/sdk-errors)
