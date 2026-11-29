# Client Store

Customer-facing store of each vendor. It takes the vendor's brand (`/brand/theme.css`) and never names the platform.

## Routes

`/` (product list or redirect), `/{slug}` (plans and "Build your own"), `/{slug}/buy` (`?plan=&interval=&feature=&instance=`), `/{slug}/orders/{id}`, `/sign-in` (also the magic link target), `/complete-account`, `/licenses`. The same routes live under `/test` for test mode, with the "Test mode: no real charges" band; the app then sends `x-store-mode: test` to the API.

The API serves the build (`bun run --filter @marquekey/store build`) on every verified store host, with its assets under `/store/`.

## Development

The API resolves vendor and product from the request host, so the dev server must be opened on a host registered for a product. Browsers resolve `*.localhost` to the loopback address, so no DNS or brand domain is needed.

```sh
bun run dev:up
bun run db:migrate
bun run db:seed
bun run dev
API_URL=http://localhost:4100 STORE_PORT=5160 bun run --filter @marquekey/store dev
```

`db:seed` creates the vendor `acme`, its products and, for `acme-server` in test mode, plans, prices, add-ons, support levels, the store switches and the host `acme.localhost`. Open:

- `http://acme.localhost:5160/test/acme-server` test mode (the live store is closed in the seed, so `/acme-server` shows the closed-store page)

`API_URL` defaults to `http://localhost:4100` and `STORE_PORT` to `5160`; the dev server proxies `/v1` and `/brand` to the API without changing the host. To use your own product, add `<name>.localhost` to the self-hosted `installer.hosts` setting and register it as a host of the product (`POST /v1/products/{id}/hosts`; it is verified at once) and enable Client Store and Checkout in Sales. Checkout needs the Stripe connection of the mode.
