import { z } from "zod";
import { connectStore } from "./db/store.js";
import { createInsightsService } from "./services/insights.js";

const env = z
  .object({
    DATABASE_URL: z.url(),
    NANSEN_API_KEY: z.string().min(1),
    NANSEN_CREDIT_BUDGET: z.coerce.number().int().min(0).max(100).default(50),
  })
  .parse(process.env);
const store = connectStore(env.DATABASE_URL);
try {
  await store.migrate();
  const insights = createInsightsService(store, {
    apiKey: env.NANSEN_API_KEY,
    demoAddresses: [],
    budgetCredits: env.NANSEN_CREDIT_BUDGET,
  });
  process.stdout.write(`${JSON.stringify(await insights.refreshConfigured())}\n`);
} finally {
  await store.close();
}
