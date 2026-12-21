import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAnvil } from "./anvil.ts";

async function unusedPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address();
  server.close();
  if (!bound || typeof bound === "string") throw new Error("Missing local database port.");
  return String(bound.port);
}

// Some integration tests clear tables. Only pass URLs of this run's disposable databases.
async function withTestDatabases(run: (url: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "nv-market-"));
  const password = randomBytes(24).toString("hex");
  const file = join(dir, "password");
  const data = join(dir, "db");
  const port = await unusedPort();
  const pg = (program: string, ...args: string[]) =>
    execFileSync(program, args, {
      stdio: ["ignore", "ignore", "inherit"],
      // PostgreSQL refuses to start on macOS when the shell has no locale.
      env: { ...process.env, LC_ALL: "C" },
    });
  let started = false;
  try {
    await writeFile(file, password, { mode: 0o600 });
    pg(
      "initdb",
      "-D",
      data,
      "--username=novera",
      "--auth-host=scram-sha-256",
      "--auth-local=trust",
      "--pwfile=" + file,
      "--no-locale",
      "--encoding=UTF8",
    );
    pg(
      "pg_ctl",
      "-D",
      data,
      "-o",
      `-h 127.0.0.1 -p ${port} -k ''`,
      "-l",
      join(dir, "postgres.log"),
      "-w",
      "start",
    );
    started = true;
    for (const name of ["novera_test", "novera_journey"]) {
      execFileSync("createdb", ["-h", "127.0.0.1", "-p", port, "-U", "novera", name], {
        env: { ...process.env, PGPASSWORD: password },
      });
    }
    await run(`postgres://novera:${password}@127.0.0.1:${port}/`);
  } finally {
    if (started) pg("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    await rm(dir, { recursive: true, force: true });
  }
}

await withTestDatabases((url) =>
  withAnvil(
    31337,
    (journey) =>
      withAnvil(
        10143,
        async (gas) => {
          const tests = spawn("pnpm", ["test", "--maxWorkers=4"], {
            stdio: "inherit",
            env: {
              ...process.env,
              TEST_DATABASE_URL: url + "novera_test",
              JOURNEY_DATABASE_URL: url + "novera_journey",
              JOURNEY_RPC_URL: "http://127.0.0.1:" + journey,
              TEST_GAS_RPC_URL: "http://127.0.0.1:" + gas,
            },
          });
          const [status] = await once(tests, "exit");
          if (status !== 0) throw new Error("Marketplace checks failed.");
        },
        "cancun",
      ),
    "cancun",
  ),
);
