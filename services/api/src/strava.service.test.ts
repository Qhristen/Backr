import assert from "node:assert/strict";
import { test } from "node:test";

test("Strava OAuth and activity sync count only recorded runs in the market window", async () => {
  process.env.STRAVA_CLIENT_ID = "123";
  process.env.STRAVA_CLIENT_SECRET = "secret";
  process.env.STRAVA_REDIRECT_URI = "http://localhost:8787/api/integrations/strava/callback";
  process.env.STRAVA_TOKEN_KEY = "1".repeat(64);
  const { StravaService } = await import("./strava.service.js");

  function repository<T extends Record<string, any>>(key: keyof T) {
    const rows = new Map<string, T>();
    return {
      rows,
      create: (value: T) => value,
      save: async (value: T) => { rows.set(String(value[key]), value); return value; },
      findOneBy: async (where: Partial<T>) => [...rows.values()].find((value) => Object.entries(where).every(([field, expected]) => value[field] === expected)) ?? null,
      findOneByOrFail: async (where: Partial<T>) => {
        const row = [...rows.values()].find((value) => Object.entries(where).every(([field, expected]) => value[field] === expected));
        if (!row) throw new Error("Row not found");
        return row;
      },
      existsBy: async (where: Partial<T>) => [...rows.values()].some((value) => Object.entries(where).every(([field, expected]) => value[field] === expected)),
      delete: async (where: Partial<T>) => { for (const [id, value] of rows) if (Object.entries(where).every(([field, expected]) => value[field] === expected)) rows.delete(id); },
    };
  }

  const connections = repository<any>("wallet");
  const states = repository<any>("state");
  const proofs = repository<any>("id");
  const createdAt = Date.now() - 60_000;
  const closeAt = Date.now() + 60_000;
  const market: any = { id: "market-1", templateId: 250, evidenceSource: "strava", creator: "wallet-1", createdAt, closeAt, status: "open", reviewStatus: "tracking", unit: "runs", progress: 0, evidenceSyncedAt: null, stravaEvidence: null };
  const markets = repository<any>("id");
  await markets.save(market);
  const service = new StravaService(connections as any, states as any, proofs as any, { markets, withLock: async (fn: () => Promise<unknown>) => fn() } as any, { emit: () => undefined } as any);
  assert.equal(service.enabled, true);

  const originalFetch = globalThis.fetch;
  let activityRequests = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/oauth/token")) return Response.json({ athlete: { id: 77 }, access_token: "private-access", refresh_token: "private-refresh", expires_at: Math.ceil(Date.now() / 1000) + 3600 });
    if (url.includes("/athlete/activities")) {
      activityRequests++;
      return Response.json([
        { id: 1, sport_type: "Run", start_date: new Date(createdAt + 20_000).toISOString(), distance: 5100, manual: false },
        { id: 2, sport_type: "TrailRun", start_date: new Date(createdAt + 30_000).toISOString(), distance: 3200, manual: false },
        { id: 3, sport_type: "Run", start_date: new Date(createdAt + 40_000).toISOString(), distance: 9000, manual: true },
        { id: 4, sport_type: "Ride", start_date: new Date(createdAt + 40_000).toISOString(), distance: 9000, manual: false },
        { id: 5, sport_type: "Run", start_date: new Date(createdAt - 1000).toISOString(), distance: 9000, manual: false },
      ]);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    const begin = await service.begin("wallet-1");
    const state = new URL(begin.url).searchParams.get("state")!;
    assert.ok(state);
    await service.callback("single-use-code", state, "read,activity:read");
    assert.equal((await service.status("wallet-1")).connected, true);
    assert.ok(!JSON.stringify([...connections.rows.values()]).includes("private-access"));
    assert.ok(!JSON.stringify([...connections.rows.values()]).includes("private-refresh"));
    const proof = await service.syncMarket("market-1", "wallet-1");
    assert.equal(proof.value, 2);
    assert.equal(market.progress, 2);
    assert.equal(market.stravaEvidence?.activities.length, 2);
    assert.equal(activityRequests, 1);
    assert.match(proof.note, /8\.3 kilometers/);
    await assert.rejects(service.callback("single-use-code", state, "read,activity:read"), /expired/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
